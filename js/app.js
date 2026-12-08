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

  $('today').textContent = new Date().toLocaleDateString('en-US', {
    weekday: 'long', month: 'long', day: 'numeric', year: 'numeric'
  });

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
    out.appendChild(el('p', 'loading', 'Checking Todoist, Trello, Canvas and calendars…'));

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

  function entryNode(e) {
    var li = el('li', 'entry');
    li.appendChild(el('span', 'time', e.time || (e.overdue ? 'Overdue' : 'Due today')));
    li.appendChild(el('span', 'title', e.title));
    var tags = el('div');
    (e.sources || []).forEach(function (s) { tags.appendChild(el('span', 'tag', s)); });
    li.appendChild(tags);
    if (e.flag) li.appendChild(el('p', 'flag', e.flag));
    return li;
  }

  function emailRow(m) {
    var li = el('li', 'entry');
    li.appendChild(el('span', 'time', m.time || ''));
    li.appendChild(el('span', 'title', m.subject));
    var tags = el('div');
    tags.appendChild(el('span', 'tag', m.from));
    li.appendChild(tags);
    return li;
  }

  function emailSection(out, email) {
    if (!email) return;
    out.appendChild(el('h2', null, 'Email'));
    if (email.summary) out.appendChild(el('p', 'note', email.summary));
    var sections = email.sections && email.sections.length
      ? email.sections
      : [{ title: '', emails: email.all || [] }];
    sections.forEach(function (s) {
      if (!s.emails || !s.emails.length) return;
      if (s.title) out.appendChild(el('h3', 'subhead', s.title + ' (' + s.emails.length + ')'));
      var ul = el('ul', 'entries');
      s.emails.forEach(function (m) { ul.appendChild(emailRow(m)); });
      out.appendChild(ul);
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
      out.appendChild(el('p', 'msg', d.message));
      var ul = el('ul', 'entries');
      (d.entries || []).forEach(function (e) { ul.appendChild(entryNode(e)); });
      if (ul.childNodes.length) out.appendChild(ul);
      emailSection(out, d.email);
      // Avoid two Try again buttons when the banner already has one.
      if (!out.querySelector('.banner button')) out.appendChild(retryButton());
      return;
    }
    if (d.note) out.appendChild(el('p', 'note', d.note));
    GROUPS.forEach(function (g) {
      var items = (d.entries || []).filter(function (e) { return e.group === g[0]; });
      if (!items.length) return;
      out.appendChild(el('h2', null, g[1]));
      var ul = el('ul', 'entries');
      items.forEach(function (e) { ul.appendChild(entryNode(e)); });
      out.appendChild(ul);
    });
    emailSection(out, d.email);
  }
})();
