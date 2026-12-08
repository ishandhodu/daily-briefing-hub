// Side panel: your avatar and name, what you asked recently, and how each source is doing.
// Opens from the button at the top right; pin it to keep it docked beside the page.
// Everything it remembers stays in this browser (localStorage). No passwords, no email content.
(function () {
  var AVATARS = [
    { id: 'scarlet', name: 'Scarlet' },
    { id: 'ward', name: 'Sir Ward' },
    { id: 'shade', name: 'Shade' },
    { id: 'sunny', name: 'Sunny' },
    { id: 'grub', name: 'Grub' },
    { id: 'bones', name: 'Bones' },
    { id: 'brute', name: 'Brute' },
    { id: 'count', name: 'Count' },
    { id: 'ogle', name: 'Ogle' },
    { id: 'blip', name: 'Blip' },
    { id: 'wisp', name: 'Wisp' },
    { id: 'grok', name: 'Grok' }
  ];
  var KEYS = { profile: 'hubProfile', pinned: 'hubPanelPinned', recent: 'hubRecent', sources: 'hubSources' };
  var MAX_RECENT = 30;

  var $ = function (id) { return document.getElementById(id); };
  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  }
  function load(key, fallback) {
    try { var v = JSON.parse(localStorage.getItem(key)); return v === null ? fallback : v; } catch (e) { return fallback; }
  }
  function save(key, v) { try { localStorage.setItem(key, JSON.stringify(v)); } catch (e) { /* private mode */ } }
  function avatarById(id) {
    for (var i = 0; i < AVATARS.length; i++) if (AVATARS[i].id === id) return AVATARS[i];
    return AVATARS[0];
  }
  function src(id) { return 'img/avatars/' + id + '.png'; }

  var side = $('side');
  var toggle = $('panel-toggle');
  var profile = load(KEYS.profile, null);
  if (!profile || !profile.avatar) profile = { avatar: 'scarlet', name: 'Scarlet' };
  var signedIn = false;

  // ---- Open, close, pin ----
  var wide = window.matchMedia('(min-width: 1100px)');
  function isPinned() { return document.body.classList.contains('pinned'); }
  function setOpen(open, focus) {
    side.classList.toggle('open', open);
    side.inert = !open;
    toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
    if (open && focus) $('panel-close').focus();
  }
  function setPinned(pin) {
    document.body.classList.toggle('pinned', pin);
    $('panel-pin').setAttribute('aria-pressed', pin ? 'true' : 'false');
    $('panel-pin').title = pin ? 'Unpin panel' : 'Pin panel';
    save(KEYS.pinned, pin);
    if (pin) setOpen(true);
  }
  toggle.addEventListener('click', function () {
    var open = !side.classList.contains('open');
    if (!open && isPinned()) setPinned(false);
    setOpen(open, true);
  });
  $('panel-close').addEventListener('click', function () {
    if (isPinned()) setPinned(false);
    setOpen(false);
    toggle.focus();
  });
  $('panel-pin').addEventListener('click', function () { setPinned(!isPinned()); });
  document.addEventListener('keydown', function (e) {
    if (e.key !== 'Escape' || !side.classList.contains('open')) return;
    if ($('avatar-dialog').open) return;
    // A pinned panel on a wide screen is part of the page; Escape leaves it alone.
    if (isPinned() && wide.matches) return;
    setOpen(false);
    toggle.focus();
  });
  // Clicking the page outside an overlay panel closes it.
  document.addEventListener('pointerdown', function (e) {
    if (!side.classList.contains('open') || (isPinned() && wide.matches)) return;
    if (side.contains(e.target) || toggle.contains(e.target) || $('avatar-dialog').contains(e.target)) return;
    setOpen(false);
  });

  // ---- Profile ----
  function paintProfile() {
    var a = avatarById(profile.avatar);
    $('side-avatar').src = src(a.id);
    $('side-avatar').alt = a.name;
    $('toggle-avatar').src = src(a.id);
    $('side-name').textContent = profile.name || a.name;
    toggle.setAttribute('aria-label', 'Open panel for ' + (profile.name || a.name));
  }

  // ---- Avatar picker ----
  var dialog = $('avatar-dialog');
  var picked = profile.avatar;
  var grid = $('avatar-grid');
  AVATARS.forEach(function (a) {
    var b = el('button', 'pick');
    b.type = 'button';
    b.setAttribute('role', 'radio');
    b.dataset.id = a.id;
    var img = el('img');
    img.src = src(a.id);
    img.alt = '';
    b.appendChild(img);
    b.appendChild(el('span', null, a.name));
    b.addEventListener('click', function () {
      var input = $('avatar-name');
      // Carry the default name along unless the person typed their own.
      if (!input.value.trim() || input.value.trim() === avatarById(picked).name) input.value = a.name;
      picked = a.id;
      markPicked();
    });
    grid.appendChild(b);
  });
  function markPicked() {
    Array.prototype.forEach.call(grid.children, function (b) {
      var on = b.dataset.id === picked;
      b.setAttribute('aria-checked', on ? 'true' : 'false');
      b.tabIndex = on ? 0 : -1;
    });
  }
  grid.addEventListener('keydown', function (e) {
    var d = { ArrowRight: 1, ArrowDown: 4, ArrowLeft: -1, ArrowUp: -4 }[e.key];
    if (!d) return;
    e.preventDefault();
    var i = AVATARS.findIndex(function (a) { return a.id === picked; });
    var next = (i + d + AVATARS.length) % AVATARS.length;
    grid.children[next].click();
    grid.children[next].focus();
  });
  $('edit-avatar').addEventListener('click', function () {
    picked = profile.avatar;
    $('avatar-name').value = profile.name || avatarById(picked).name;
    markPicked();
    dialog.showModal();
    grid.querySelector('[aria-checked="true"]').focus();
  });
  $('avatar-form').addEventListener('submit', function (e) {
    e.preventDefault();
    var name = $('avatar-name').value.trim().slice(0, 24) || avatarById(picked).name;
    profile = { avatar: picked, name: name };
    save(KEYS.profile, profile);
    paintProfile();
    dialog.close();
  });
  $('avatar-cancel').addEventListener('click', function () { dialog.close(); });

  // ---- Tabs ----
  var tabs = [$('tab-recent'), $('tab-sources')];
  function selectTab(i) {
    tabs.forEach(function (t, j) {
      t.setAttribute('aria-selected', i === j ? 'true' : 'false');
      t.tabIndex = i === j ? 0 : -1;
      $(t.getAttribute('aria-controls')).hidden = i !== j;
    });
  }
  tabs.forEach(function (t, i) {
    t.addEventListener('click', function () { selectTab(i); });
    t.addEventListener('keydown', function (e) {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      e.preventDefault();
      var n = (i + 1) % tabs.length;
      selectTab(n);
      tabs[n].focus();
    });
  });

  // ---- Recent questions ----
  var OUTCOME = {
    ok: 'Briefing ready',
    empty: 'Nothing due or scheduled',
    offtopic: 'Not about your day',
    model_error: 'Showed the plain list',
    error: "Couldn't build the briefing"
  };
  function dayLabel(t) {
    var d = new Date(t), today = new Date();
    var start = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime();
    if (t >= start) return 'Today';
    if (t >= start - 864e5) return 'Yesterday';
    return d.toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric' });
  }
  function paintRecent() {
    var box = $('pane-recent');
    box.textContent = '';
    var items = load(KEYS.recent, []);
    if (!items.length) {
      box.appendChild(el('p', 'side-empty', 'Questions you ask show up here.'));
      return;
    }
    var group = null, ul = null;
    items.forEach(function (r) {
      var label = dayLabel(r.at);
      if (label !== group) {
        group = label;
        box.appendChild(el('h3', 'side-group', label));
        ul = el('ul', 'side-list');
        box.appendChild(ul);
      }
      var li = el('li');
      var b = el('button', 'side-item');
      b.type = 'button';
      b.title = 'Ask this again';
      b.appendChild(el('span', 'side-check ' + (r.status === 'ok' || r.status === 'empty' ? 'good' : 'warn'), r.status === 'ok' || r.status === 'empty' ? '✓' : '!'));
      var text = el('span', 'side-text');
      text.appendChild(el('span', 'side-title', r.q));
      text.appendChild(el('span', 'side-sub', OUTCOME[r.status] || OUTCOME.error));
      text.appendChild(el('span', 'side-time', new Date(r.at).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })));
      b.appendChild(text);
      b.addEventListener('click', function () {
        var q = document.getElementById('question');
        if (!q) { document.getElementById('password').focus(); return; }
        q.value = r.q;
        document.getElementById('ask-btn').click();
        if (!(isPinned() && wide.matches)) setOpen(false);
      });
      li.appendChild(b);
      ul.appendChild(li);
    });
  }

  // ---- Sources ----
  function paintSources() {
    var box = $('pane-sources');
    box.textContent = '';
    var list = load(KEYS.sources, null);
    if (!list) {
      box.appendChild(el('p', 'side-empty', 'Ask once and each source shows its status here.'));
      return;
    }
    var ul = el('ul', 'side-list');
    list.forEach(function (s) {
      var li = el('li', 'side-source');
      var state = !s.configured ? 'off' : s.ok ? 'on' : 'bad';
      li.appendChild(el('span', 'dot ' + state));
      li.appendChild(el('span', 'side-title', s.name));
      li.appendChild(el('span', 'side-sub', state === 'on' ? 'Connected' : state === 'off' ? 'Not set up' : "Couldn't reach"));
      ul.appendChild(li);
    });
    box.appendChild(ul);
  }

  function paintStatus() {
    var line = $('side-status');
    var list = load(KEYS.sources, null);
    var cls = 'idle', text = 'Signed out';
    if (signedIn) {
      text = 'Signed in';
      if (list) {
        var live = list.filter(function (s) { return s.configured; });
        var bad = live.filter(function (s) { return !s.ok; }).length;
        cls = bad ? 'warn' : 'good';
        text = bad ? bad + (bad === 1 ? ' source needs' : ' sources need') + ' attention' : 'Connected to ' + live.length + ' sources';
      }
    }
    line.className = 'side-status ' + cls;
    line.textContent = text;
  }

  // ---- Hooks for app.js ----
  window.hubPanel = {
    signedIn: function (yes) { signedIn = !!yes; paintStatus(); },
    // Business calendar isn't used, so it never counts against the status.
    recordAsk: function (question, status, sources) {
      var items = load(KEYS.recent, []);
      items.unshift({ q: String(question).slice(0, 200), status: status, at: Date.now() });
      save(KEYS.recent, items.slice(0, MAX_RECENT));
      if (sources && sources.length) {
        save(KEYS.sources, sources
          .filter(function (s) { return !(s.name === 'Google (business)' && !s.configured); })
          .map(function (s) { return { name: s.name, configured: !!s.configured, ok: !!s.ok }; }));
      }
      paintRecent();
      paintSources();
      paintStatus();
    }
  };

  paintProfile();
  paintRecent();
  paintSources();
  paintStatus();
  selectTab(0);
  if (load(KEYS.pinned, false)) setPinned(true);
  else setOpen(false);
  // Turn transitions on only after the first paint so a pinned panel doesn't slide in on load.
  requestAnimationFrame(function () { document.body.classList.add('panel-ready'); });
})();
