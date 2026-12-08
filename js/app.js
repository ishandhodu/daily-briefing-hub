(function () {
  var KEY = 'hubPassword';
  var DEFAULT_Q = 'What do I have to do today?';
  var GROUPS = [['morning', 'Morning'], ['afternoon', 'Afternoon'], ['evening', 'Evening'], ['anytime', 'Anytime']];
  var $ = function (id) { return document.getElementById(id); };
  var inFlight = false;
  var loginBusy = false;
  // Bumped on sign-out, on each login attempt and on each Ask; a response whose
  // token is no longer current is stale and ignored.
  var token = 0;

  // A heading with a colored icon square, like the Settings app.
  function heading(text, icon, glyph) {
    var h = el('h2');
    h.appendChild(el('span', 'icon icon-' + icon, glyph)).setAttribute('aria-hidden', 'true');
    h.appendChild(document.createTextNode(text));
    return h;
  }

  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  }

  // ---- Clock ----
  // The sky behind the clock follows the hour: dawn, day, dusk, night.
  function skyFor(h) {
    if (h >= 5 && h < 8) return 'dawn';
    if (h >= 8 && h < 17) return 'day';
    if (h >= 17 && h < 20) return 'dusk';
    return 'night';
  }
  function tick() {
    var now = new Date();
    var parts = now.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }).split(' ');
    $('clock-time').textContent = parts[0];
    $('clock-ampm').textContent = parts[1] || '';
    $('today').textContent = now.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' });
    var h = now.getHours();
    $('greeting').textContent = (h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening') + ', Ishan';
    $('now').setAttribute('data-sky', skyFor(h));
  }
  tick();
  // Re-sync to the top of each second so the minute flips on time.
  setTimeout(function () { tick(); setInterval(tick, 1000); }, 1000 - (Date.now() % 1000));

  // ---- Weather ----
  // Babson College, used until (or unless) the browser shares a location.
  var HOME = { lat: 42.2968, lon: -71.2662, place: 'Wellesley, MA' };
  var WEATHER = {
    0: 'Clear', 1: 'Mostly clear', 2: 'Partly cloudy', 3: 'Cloudy',
    45: 'Fog', 48: 'Fog',
    51: 'Drizzle', 53: 'Drizzle', 55: 'Drizzle', 56: 'Freezing drizzle', 57: 'Freezing drizzle',
    61: 'Light rain', 63: 'Rain', 65: 'Heavy rain', 66: 'Freezing rain', 67: 'Freezing rain',
    71: 'Light snow', 73: 'Snow', 75: 'Heavy snow', 77: 'Snow grains',
    80: 'Showers', 81: 'Showers', 82: 'Heavy showers', 85: 'Snow showers', 86: 'Snow showers',
    95: 'Thunderstorm', 96: 'Thunderstorm', 99: 'Thunderstorm'
  };
  var weatherReq = 0;
  var spot = HOME;
  function loadWeather(lat, lon, place) {
    var r = ++weatherReq;
    spot = { lat: lat, lon: lon, place: place };
    $('place').textContent = place;
    var url = 'https://api.open-meteo.com/v1/forecast?latitude=' + lat.toFixed(3) + '&longitude=' + lon.toFixed(3) +
      '&current=temperature_2m,weather_code&daily=temperature_2m_max,temperature_2m_min' +
      '&temperature_unit=fahrenheit&timezone=auto&forecast_days=1';
    fetch(url).then(function (res) {
      if (!res.ok) throw new Error('weather');
      return res.json();
    }).then(function (w) {
      if (r !== weatherReq) return;
      $('temp').textContent = Math.round(w.current.temperature_2m) + '°';
      $('cond').textContent = WEATHER[w.current.weather_code] || '';
      $('hilo').textContent = 'H:' + Math.round(w.daily.temperature_2m_max[0]) + '°  L:' + Math.round(w.daily.temperature_2m_min[0]) + '°';
    }).catch(function () {
      if (r !== weatherReq) return;
      $('temp').textContent = '--°';
      $('cond').textContent = 'Weather unavailable';
      $('hilo').textContent = '';
    });
  }
  loadWeather(HOME.lat, HOME.lon, HOME.place);
  if (navigator.geolocation) {
    navigator.geolocation.getCurrentPosition(function (pos) {
      var lat = pos.coords.latitude;
      var lon = pos.coords.longitude;
      fetch('https://api.bigdatacloud.net/data/reverse-geocode-client?localityLanguage=en&latitude=' + lat.toFixed(3) + '&longitude=' + lon.toFixed(3))
        .then(function (res) { return res.ok ? res.json() : {}; })
        .catch(function () { return {}; })
        .then(function (g) {
          var city = g.city || g.locality || '';
          var region = (g.principalSubdivisionCode || '').split('-')[1] || g.countryName || '';
          loadWeather(lat, lon, city ? city + (region ? ', ' + region : '') : 'Current location');
        });
    }, function () { /* declined or unavailable: keep Wellesley */ }, { timeout: 10000, maximumAge: 30 * 60 * 1000 });
  }
  // Refresh every 30 minutes while the tab is visible.
  setInterval(function () { if (!document.hidden) loadWeather(spot.lat, spot.lon, spot.place); }, 30 * 60 * 1000);

  // ---- Auth ----
  function setLoginMsg(t) { $('login-msg').textContent = t || ''; }

  function post(path, body) {
    return fetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
  }

  function panel(method) {
    var args = Array.prototype.slice.call(arguments, 1);
    if (window.hubPanel) window.hubPanel[method].apply(null, args);
  }

  function showAsk() {
    panel('signedIn', true);
    $('gate').hidden = true;
    if ($('ask')) return;
    var s = el('section');
    s.id = 'ask';
    s.appendChild(heading('Briefing', 'briefing', '✦'));
    var form = el('form', 'row');
    form.id = 'ask-form';
    var label = el('label', 'sr', 'Question');
    label.htmlFor = 'question';
    var input = el('input');
    input.type = 'text';
    input.id = 'question';
    input.value = DEFAULT_Q;
    var btn = el('button', null, 'Ask');
    btn.type = 'submit';
    btn.id = 'ask-btn';
    form.appendChild(label);
    form.appendChild(input);
    form.appendChild(btn);
    form.addEventListener('submit', function (e) { e.preventDefault(); ask(); });
    s.appendChild(form);
    var status = el('p', 'msg');
    status.id = 'ask-msg';
    status.setAttribute('role', 'alert');
    s.appendChild(status);
    var out = el('div');
    out.id = 'results';
    out.setAttribute('aria-live', 'polite');
    s.appendChild(out);
    var so = el('p', 'signout');
    var sob = el('button', 'linkbtn', 'Sign out');
    sob.type = 'button';
    sob.addEventListener('click', function () { signOut(); });
    so.appendChild(sob);
    s.appendChild(so);
    $('gate').parentNode.insertBefore(s, $('gate').nextSibling);
  }

  function signOut(msg) {
    panel('signedIn', false);
    sessionStorage.removeItem(KEY);
    var s = $('ask');
    if (s) s.remove();
    token++;
    inFlight = false;
    $('password').value = '';
    $('gate').hidden = false;
    setLoginMsg(msg);
  }

  $('login-form').addEventListener('submit', function (e) {
    e.preventDefault();
    if (loginBusy) return;
    loginBusy = true;
    $('login-btn').disabled = true;
    var t = ++token;
    var pw = $('password').value;
    setLoginMsg('');
    post('/api/login', { password: pw }).then(function (res) {
      if (t !== token) return;
      if (res.status === 200) {
        sessionStorage.setItem(KEY, pw);
        $('password').value = '';
        showAsk();
      } else if (res.status === 401) {
        $('password').value = '';
        setLoginMsg('Wrong password.');
      } else {
        setLoginMsg('Something went wrong. Try again.');
      }
    }).catch(function () {
      if (t === token) setLoginMsg("Couldn't reach the hub. Check your connection and try again.");
    }).then(function () {
      loginBusy = false;
      $('login-btn').disabled = false;
    });
  });

  // Silent re-check of a stored password on load.
  var stored = sessionStorage.getItem(KEY);
  if (stored) {
    var rt = token;
    post('/api/login', { password: stored }).then(function (res) {
      if (rt !== token) return;
      if (res.status === 200) showAsk();
      else if (res.status === 401) sessionStorage.removeItem(KEY);
    }).catch(function () { /* stay signed out; keep stored password */ });
  }

  // ---- Ask ----
  function ask() {
    if (inFlight) return;
    var q = $('question').value.trim();
    var msg = $('ask-msg');
    var out = $('results');
    if (!q) {
      msg.textContent = 'Type a question or use the default.';
      return;
    }
    inFlight = true;
    var t = ++token;
    msg.textContent = '';
    out.textContent = '';
    var btn = $('ask-btn');
    btn.disabled = true;
    out.appendChild(el('p', 'loading', 'Checking your tasks, calendars and email…'));

    post('/api/briefing', { password: sessionStorage.getItem(KEY), question: q })
      .then(function (res) {
        return res.json().catch(function () { return {}; }).then(function (data) {
          return { status: res.status, data: data };
        });
      })
      .then(function (r) {
        if (t !== token) return;
        if (r.status === 401) { signOut('Wrong password.'); return; }
        out.textContent = '';
        panel('recordAsk', q, r.status === 200 ? r.data.status : 'error', r.status === 200 ? r.data.sources : null);
        if (r.status !== 200) {
          out.appendChild(el('p', 'msg', r.data.error || 'Something went wrong.'));
          out.appendChild(retryButton());
        } else {
          render(out, r.data);
        }
      })
      .catch(function () {
        if (t !== token) return;
        out.textContent = '';
        panel('recordAsk', q, 'error', null);
        out.appendChild(el('p', 'msg', "Couldn't reach the hub. Check your connection and try again."));
        out.appendChild(retryButton());
      })
      .then(function () {
        if (t !== token) return;
        inFlight = false;
        var b = $('ask-btn');
        if (b) b.disabled = false;
      });
  }

  function retryButton() {
    var b = el('button', null, 'Try again');
    b.type = 'button';
    b.addEventListener('click', ask);
    return b;
  }

  // ---- Rendering ----
  var SOURCE_COLORS = {
    'Todoist': '#ff9f0a',
    'Trello': '#0a84ff',
    'Canvas': '#ff375f',
    'Google (personal)': '#30d158',
    'Google (business)': '#64d2ff',
    'Outlook': '#5e5ce6',
    'Gmail': '#bf5af2'
  };

  function banner(sources) {
    var box = el('div', 'banner');
    var failed = false;
    (sources || []).forEach(function (s) {
      // Ishan has no business calendar to connect, so its absence isn't news.
      if (!s.configured && s.name === 'Google (business)') return;
      if (!s.configured) {
        box.appendChild(el('p', null, s.name === 'Outlook'
          ? "Outlook isn't connected, so school meetings are left out."
          : s.name + " isn't set up yet."));
      } else if (!s.ok) {
        failed = true;
        box.appendChild(el('p', null, "Couldn't reach " + s.name + '. Items from ' + s.name + ' are missing.'));
      }
    });
    if (failed) box.appendChild(retryButton());
    return box.childNodes.length ? box : null;
  }

  function sourceTag(name) {
    var t = el('span', 'src', name);
    if (SOURCE_COLORS[name]) t.style.setProperty('--dot', SOURCE_COLORS[name]);
    return t;
  }

  function entryNode(e) {
    var li = el('li', 'entry');
    var time = el('span', 'time', e.time || (e.overdue ? 'Overdue' : 'All day'));
    if (e.overdue) time.className = 'time overdue';
    li.appendChild(time);
    li.appendChild(el('span', 'title', e.title));
    var meta = el('div', 'meta');
    (e.sources || []).forEach(function (s) { meta.appendChild(sourceTag(s)); });
    li.appendChild(meta);
    if (e.flag) li.appendChild(el('p', 'flag', e.flag));
    return li;
  }

  function mailNode(m) {
    var li = el('li', m.unread ? 'mail unread' : 'mail');
    li.appendChild(el('span', 'from', m.from));
    li.appendChild(el('span', 'when', m.time || ''));
    li.appendChild(el('span', 'subject', m.subject));
    return li;
  }

  function list(rows, make) {
    var ul = el('ul', 'panel rows');
    rows.forEach(function (r) { ul.appendChild(make(r)); });
    return ul;
  }

  function daySection(out, entries) {
    if (!entries || !entries.length) return;
    out.appendChild(heading('Your day', 'day', String(new Date().getDate())));
    GROUPS.forEach(function (g) {
      var rows = entries.filter(function (e) { return e.group === g[0]; });
      if (!rows.length) return;
      out.appendChild(el('p', 'group-title tint-' + g[0], g[1]));
      out.appendChild(list(rows, entryNode));
    });
  }

  function emailSection(out, email) {
    if (!email || !email.sections || !email.sections.length) return;
    out.appendChild(heading('Email', 'mail', '✉'));
    if (email.summary) out.appendChild(el('p', 'summary', email.summary));
    email.sections.forEach(function (s) {
      var n = s.emails.length;
      if (s.folded) {
        // Social, Forums and Promotions start closed so real mail stays on top.
        var d = el('details', 'panel');
        d.style.marginTop = '12px';
        var sum = el('summary');
        sum.appendChild(el('span', null, s.title + ' '));
        sum.lastChild.appendChild(el('span', 'count', String(n)));
        d.appendChild(sum);
        var ul = el('ul', 'rows');
        s.emails.forEach(function (m) { ul.appendChild(mailNode(m)); });
        d.appendChild(ul);
        out.appendChild(d);
        return;
      }
      out.appendChild(el('p', 'group-title tint-' + s.key, s.title + ' (' + n + ')'));
      out.appendChild(list(s.emails, mailNode));
    });
  }

  function render(out, d) {
    var b = banner(d.sources);
    if (b) out.appendChild(b);
    if (d.status === 'empty' || d.status === 'offtopic') {
      out.appendChild(el('p', 'empty', d.message));
      return;
    }
    if (d.status === 'model_error') {
      out.appendChild(el('p', 'fallback-msg', "Couldn't write a summary this time, so here is everything, sorted."));
    } else if (d.note) {
      out.appendChild(el('p', 'summary', d.note));
    }
    daySection(out, d.entries);
    emailSection(out, d.email);
    // Avoid two Try again buttons when the banner already has one.
    if (d.status === 'model_error' && !out.querySelector('.banner button')) {
      var p = el('p', 'signout');
      p.appendChild(retryButton());
      out.appendChild(p);
    }
  }
})();
