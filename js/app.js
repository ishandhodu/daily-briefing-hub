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

  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  }

  var now = new Date();
  $('today').textContent = now.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' });
  var hour = now.getHours();
  $('greeting').textContent = (hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening') + ', Ishan';

  // ---- Tabs ----
  var names = Object.keys(window.HUB_LINKS || {});
  var tabButtons = [];
  function selectTab(i, focus) {
    tabButtons.forEach(function (b, j) {
      b.setAttribute('aria-selected', j === i ? 'true' : 'false');
      b.tabIndex = j === i ? 0 : -1;
    });
    var list = $('links');
    list.textContent = '';
    list.setAttribute('aria-labelledby', 'tab-' + i);
    window.HUB_LINKS[names[i]].forEach(function (l) {
      var li = el('li');
      var a = el('a', null, l.label);
      a.href = l.url;
      a.target = '_blank';
      a.rel = 'noopener';
      li.appendChild(a);
      list.appendChild(li);
    });
    if (focus) tabButtons[i].focus();
  }
  names.forEach(function (n, i) {
    var b = el('button', null, n);
    b.type = 'button';
    b.id = 'tab-' + i;
    b.setAttribute('role', 'tab');
    b.addEventListener('click', function () { selectTab(i); });
    b.addEventListener('keydown', function (e) {
      var d = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
      if (e.key === 'Home') d = -i;
      if (e.key === 'End') d = names.length - 1 - i;
      if (!d) return;
      e.preventDefault();
      selectTab((i + d + names.length) % names.length, true);
    });
    tabButtons.push(b);
    $('tabs').appendChild(b);
  });
  if (names.length) selectTab(0);

  // ---- Auth ----
  function setLoginMsg(t) { $('login-msg').textContent = t || ''; }

  function post(path, body) {
    return fetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
  }

  function showAsk() {
    $('gate').hidden = true;
    if ($('ask')) return;
    var s = el('section');
    s.id = 'ask';
    s.appendChild(el('h2', null, 'Briefing'));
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
    out.appendChild(el('h2', null, 'Your day'));
    GROUPS.forEach(function (g) {
      var rows = entries.filter(function (e) { return e.group === g[0]; });
      if (!rows.length) return;
      out.appendChild(el('p', 'group-title', g[1]));
      out.appendChild(list(rows, entryNode));
    });
  }

  function emailSection(out, email) {
    if (!email || !email.sections || !email.sections.length) return;
    out.appendChild(el('h2', null, 'Email'));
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
      out.appendChild(el('p', 'group-title', s.title + ' (' + n + ')'));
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
