// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Martin
// Modified 2026-12-22: P6a coverage for the calendar month view, event editor, import and export.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

function interpolate(template, params) {
  if (!params) return template;
  return String(template).replace(/\{(\w+)\}/g, (match, name) => (name in params ? String(params[name]) : match));
}

function fastTimer(callback, ms) {
  return setTimeout(callback, Math.min(Number(ms) || 0, 5));
}

function loadPlugin(activeLanguage = 'en', options = {}) {
  let loaded;
  const active = activeLanguage;
  const sandbox = {
    URL,
    URLSearchParams,
    console,
    setTimeout: fastTimer,
    clearTimeout,
    fetch: options.fetch,
    Blob: options.Blob,
    location: { origin: 'http://localhost', search: '' },
    window: { __ModuleLoader__: { load(module) { loaded = module; } } },
  };
  if (options.document) sandbox.document = options.document;
  vm.runInNewContext(readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8'), sandbox);
  assert.ok(loaded);

  const fakeReact = {
    createElement: (type, props, ...children) => ({ type, props, children }),
    useState: (value) => [typeof value === 'function' ? value() : value, () => {}],
    useEffect: () => {},
    useRef: (value) => ({ current: value }),
    createContext: (defaultValue) => ({ defaultValue, Provider: 'ContextProvider' }),
    useContext: (context) => (context ? context.defaultValue : undefined),
    Fragment: 'Fragment',
  };
  const plugin = loaded.factory(() => fakeReact);

  const dictionaries = {};
  const ctx = {
    effect: (callback) => callback(),
    locale: {
      getSnapshot: () => ({ active }),
      bind: (ns) => (key, params) => {
        const template = dictionaries[ns]?.[active]?.[key];
        if (template === undefined) return key;
        return interpolate(template, params);
      },
      register: (ns, messages) => {
        dictionaries[ns] = messages;
        return () => {
          delete dictionaries[ns];
        };
      },
      subscribe: () => () => {},
    },
    slots: {
      inject: (name, callback) => callback(),
      register: () => () => {},
    },
  };
  plugin.apply(ctx);
  return { plugin, dictionaries };
}

function json(payload, { ok = true, status = 200 } = {}) {
  return { ok, status, json: async () => payload };
}

function tick(ms = 10) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function walkTree(node, visit) {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const child of node) walkTree(child, visit);
    return;
  }
  visit(node);
  if (Array.isArray(node.children)) {
    for (const child of node.children) walkTree(child, visit);
  }
}

function findTreeNode(tree, predicate) {
  let found = null;
  walkTree(tree, (node) => {
    if (!found && predicate(node)) found = node;
  });
  return found;
}

function findAllTreeNodes(tree, predicate) {
  const found = [];
  walkTree(tree, (node) => {
    if (predicate(node)) found.push(node);
  });
  return found;
}

function classList(node) {
  return String(node?.props?.className || '').split(' ').filter(Boolean);
}

function hasClass(node, name) {
  return classList(node).includes(name);
}

function account() {
  return { id: 'acc-1', configured: true, kind: 'imap', provider: 'custom', email: 'me@example.com' };
}

function setCalendarState(ui, patch = {}) {
  ui.set((prev) => ({
    ...prev,
    account: account(),
    activeId: 'acc-1',
    status: { account: account(), connected: true },
    view: 'calendar',
    calendar: {
      ...prev.calendar,
      year: 2024,
      month: 0,
      selectedDay: '2024-01-20',
      loaded: false,
      loading: false,
      error: null,
      events: [],
      importing: false,
      exporting: false,
      deletingId: '',
      editor: prev.calendar.editor && prev.calendar.editor.open ? prev.calendar.editor : { ...prev.calendar.editor, open: false },
      ...patch,
    },
  }));
}

function calendarEventsFixture() {
  const timed = (id, title, day, hour, overrides = {}) => ({
    id,
    title,
    location: '',
    start: new Date(2024, 0, day, hour, 0, 0).toISOString(),
    end: new Date(2024, 0, day, hour + 1, 0, 0).toISOString(),
    allDay: false,
    recurring: false,
    uid: `uid-${id}`,
    source: 'local',
    ...overrides,
  });
  return [
    { id: 'a1', title: 'Conference', location: 'Hall', start: '2024-01-14', end: '2024-01-16', allDay: true, recurring: false, uid: 'uid-a1', source: 'local' },
    timed('m1', 'Meeting 1', 15, 9, { location: 'Room A' }),
    timed('m2', 'Meeting 2', 15, 10),
    timed('m3', 'Meeting 3', 15, 11),
    timed('m4', 'Meeting 4', 15, 12),
    timed('m5', 'Meeting 5', 15, 13),
    timed('d1', 'Dentist', 20, 11, { location: 'Clinic' }),
  ];
}

test('calendar helpers build a Monday-first 6-week grid and place all-day and timed events', () => {
  const { plugin } = loadPlugin('en');
  const T = plugin.__test;

  assert.equal(T.calendarDateKey(new Date(2026, 11, 5, 23, 30)), '2026-12-05');
  assert.equal(T.calendarDateKey('2026-12-05'), '2026-12-05');
  assert.equal(T.calendarDateKey(''), '');
  const parsed = T.calendarParseDateKey('2024-02-29');
  assert.ok(parsed);
  assert.equal(parsed.getFullYear(), 2024);
  assert.equal(parsed.getMonth(), 1);
  assert.equal(parsed.getDate(), 29);
  assert.equal(T.calendarParseDateKey('2023-02-29'), null);
  assert.equal(T.calendarParseDateKey('not-a-date'), null);
  assert.equal(T.calendarAddDaysKey('2026-12-31', 1), '2027-01-01');
  assert.equal(T.calendarAddDaysKey('2026-03-01', -1), '2026-02-28');
  assert.equal(T.calendarAddDaysKey('bad', 1), '');

  // January 2024 starts on a Monday; the grid runs 42 days from Jan 1 to Feb 11.
  let grid = T.calendarMonthGrid(2024, 0);
  assert.equal(grid.cells.length, 42);
  assert.equal(grid.cells[0].key, '2024-01-01');
  assert.equal(grid.cells[0].inMonth, true);
  assert.equal(grid.cells[31].key, '2024-02-01');
  assert.equal(grid.cells[31].inMonth, false);
  assert.equal(grid.cells[41].key, '2024-02-11');
  assert.equal(grid.start.toISOString(), new Date(2024, 0, 1).toISOString());
  assert.equal(grid.end.toISOString(), new Date(2024, 1, 12).toISOString());

  // September 2024 starts on a Sunday, so the grid starts Monday Aug 26.
  grid = T.calendarMonthGrid(2024, 8);
  assert.equal(grid.cells[0].key, '2024-08-26');
  assert.equal(grid.cells[0].inMonth, false);
  assert.equal(grid.cells[6].key, '2024-09-01');
  assert.equal(grid.cells[6].inMonth, true);

  const labels = Array.from(T.calendarWeekdayLabels());
  assert.equal(labels.length, 7);
  const formatter = new Intl.DateTimeFormat('en-US', { weekday: 'short' });
  assert.equal(labels[0], formatter.format(new Date(2024, 0, 1, 12)));
  assert.equal(labels[6], formatter.format(new Date(2024, 0, 7, 12)));
  assert.ok(T.calendarMonthLabel(2024, 0).includes('2024'));
  assert.ok(T.calendarDayLabel('2024-01-15').includes('2024'));
  assert.equal(T.calendarTimeOf(new Date(2024, 0, 15, 9, 5)), new Intl.DateTimeFormat('en-US', { hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(2024, 0, 15, 9, 5)));

  const allDay = { id: 'a1', title: 'Holiday', allDay: true, start: '2026-12-01', end: '2026-12-03' };
  assert.deepEqual(Array.from(T.calendarEventDayKeys(allDay)), ['2026-12-01', '2026-12-02']);
  assert.deepEqual(Array.from(T.calendarEventDayKeys(allDay, '2026-12-02', '2026-12-03')), ['2026-12-02']);

  const across = {
    id: 't1',
    title: 'Late',
    allDay: false,
    start: new Date(2026, 11, 5, 23, 0).toISOString(),
    end: new Date(2026, 11, 6, 1, 0).toISOString(),
  };
  assert.deepEqual(Array.from(T.calendarEventDayKeys(across)), ['2026-12-05', '2026-12-06']);
  const midnightEnd = {
    id: 't2',
    allDay: false,
    start: new Date(2026, 11, 5, 22, 0).toISOString(),
    end: new Date(2026, 11, 6, 0, 0).toISOString(),
  };
  assert.deepEqual(Array.from(T.calendarEventDayKeys(midnightEnd)), ['2026-12-05']);
  const sameDay = {
    id: 't3',
    title: 'Same day',
    allDay: false,
    start: new Date(2026, 11, 5, 9, 0).toISOString(),
    end: new Date(2026, 11, 5, 10, 0).toISOString(),
  };
  assert.deepEqual(Array.from(T.calendarEventDayKeys(sameDay)), ['2026-12-05']);

  const events = [
    sameDay,
    allDay,
    across,
    { id: 'a2', title: 'Alpha', allDay: true, start: '2026-12-05', end: '2026-12-06' },
  ];
  const byDay = T.calendarEventsByDay(events);
  assert.deepEqual(Array.from(byDay['2026-12-05']).map((event) => event.id), ['a2', 't3', 't1']);
  assert.deepEqual(Array.from(byDay['2026-12-02']).map((event) => event.id), ['a1']);
  assert.deepEqual(Array.from(byDay['2026-12-06']).map((event) => event.id), ['t1']);

  assert.equal(
    T.calendarEventTimeLabel({ id: 'a0', allDay: true, start: '2026-12-01', end: '2026-12-02' }),
    'All day',
  );
  assert.equal(
    T.calendarEventTimeLabel({ id: 'a3', allDay: true, start: '2026-12-01', end: '2026-12-03' }),
    'All day · 2026-12-01 – 2026-12-02',
  );
  const timedLabel = T.calendarEventTimeLabel(sameDay);
  assert.ok(timedLabel.includes('–'));
  assert.ok(timedLabel.includes(T.calendarTimeOf(new Date(sameDay.start))));
  assert.ok(timedLabel.includes(T.calendarTimeOf(new Date(sameDay.end))));
  assert.equal(T.calendarEventChipTime(allDay), '');
  assert.equal(T.calendarEventChipTime(sameDay), T.calendarTimeOf(new Date(sameDay.start)));
  assert.equal(T.calendarStartDayKey(allDay.start, true), '2026-12-01');
  assert.equal(T.calendarStartDayKey(sameDay.start, false), '2026-12-05');

  const timedEditor = T.calendarEditorFromEvent({
    id: 'e1',
    title: 'Meet',
    description: 'Desc',
    location: 'Room',
    allDay: false,
    start: new Date(2026, 11, 5, 9, 0).toISOString(),
    end: new Date(2026, 11, 5, 10, 0).toISOString(),
  });
  assert.equal(timedEditor.mode, 'edit');
  assert.equal(timedEditor.open, true);
  assert.equal(timedEditor.id, 'e1');
  assert.equal(timedEditor.title, 'Meet');
  assert.equal(timedEditor.start, '2026-12-05T09:00');
  assert.equal(timedEditor.end, '2026-12-05T10:00');
  assert.equal(timedEditor.location, 'Room');
  assert.equal(timedEditor.description, 'Desc');
  assert.equal(timedEditor.loading, false);
  const allDayEditor = T.calendarEditorFromEvent({ id: 'a1', title: 'Holiday', allDay: true, start: '2026-12-01', end: '2026-12-03' });
  assert.equal(allDayEditor.allDay, true);
  assert.equal(allDayEditor.start, '2026-12-01');
  assert.equal(allDayEditor.end, '2026-12-03');
  assert.equal(T.parseCalendarDateTime('2026-12-05T09:00').getTime(), new Date(2026, 11, 5, 9, 0).getTime());
  assert.equal(T.parseCalendarDateTime(''), null);
  assert.equal(T.parseCalendarDateTime('nope'), null);
});

test('the month view loads the visible grid range, renders chips and agenda, and opens the editor from events and days', async () => {
  const calls = [];
  const events = calendarEventsFixture();
  const fetch = async (url, options = {}) => {
    const parsed = new URL(String(url));
    const method = options.method || 'GET';
    calls.push({ pathname: parsed.pathname, query: parsed.searchParams, method });
    if (parsed.pathname.endsWith('/api/calendar/events')) {
      return json({ ok: true, events, total: events.length, truncated: false });
    }
    if (parsed.pathname.endsWith('/api/calendar/event')) {
      const id = parsed.searchParams.get('id');
      const base = events.find((event) => event.id === id);
      if (!base) return json({ ok: false, error: { code: 'CALENDAR_NOT_FOUND', message: 'missing' } }, { ok: false, status: 404 });
      return json({ ok: true, event: { ...base, description: id === 'm1' ? 'Full description' : '', rrule: '', attendees: [], organizer: null } });
    }
    throw new Error(`unexpected request ${method} ${parsed.pathname}`);
  };
  const { plugin } = loadPlugin('en', { fetch });
  const T = plugin.__test;
  const { actions, ui } = T;
  const dict = T.dictionaries.en;
  setCalendarState(ui);

  assert.equal(await actions.loadCalendar(), true);
  let state = ui.getSnapshot();
  assert.equal(state.calendar.loaded, true);
  assert.equal(state.calendar.loading, false);
  assert.equal(state.calendar.error, null);
  assert.equal(state.calendar.events.length, 7);
  const eventsCall = calls.find((call) => call.pathname.endsWith('/api/calendar/events'));
  assert.ok(eventsCall);
  assert.equal(eventsCall.method, 'GET');
  assert.equal(eventsCall.query.get('start'), new Date(2024, 0, 1).toISOString());
  assert.equal(eventsCall.query.get('end'), new Date(2024, 1, 12).toISOString());
  assert.equal(eventsCall.query.get('limit'), '200');

  let view = T.CalendarView({ state });
  assert.ok(JSON.stringify(view).includes(T.calendarMonthLabel(2024, 0)));
  assert.ok(JSON.stringify(view).includes(dict['calendar.today']));
  assert.ok(findTreeNode(view, (node) => node.type === 'button' && node.props?.['aria-label'] === dict['calendar.prevMonth']));
  assert.ok(findTreeNode(view, (node) => node.type === 'button' && node.props?.['aria-label'] === dict['calendar.nextMonth']));
  const weekdayNodes = findAllTreeNodes(view, (node) => hasClass(node, 'calendar-weekday'));
  assert.equal(weekdayNodes.length, 7);
  const weekdayLabels = Array.from(T.calendarWeekdayLabels());
  assert.ok(JSON.stringify(weekdayNodes[0]).includes(weekdayLabels[0]));
  assert.ok(JSON.stringify(weekdayNodes[6]).includes(weekdayLabels[6]));
  const cellNodes = findAllTreeNodes(view, (node) => node.props && typeof node.props['data-day'] === 'string');
  assert.equal(cellNodes.length, 42);
  assert.ok(JSON.stringify(view).includes(dict['calendar.import']));
  assert.ok(JSON.stringify(view).includes(dict['calendar.export']));
  assert.ok(JSON.stringify(view).includes(dict['calendar.newEvent']));

  // The fixture's selected day is Jan 20.
  const cell20 = cellNodes.find((node) => node.props['data-day'] === '2024-01-20');
  assert.ok(hasClass(cell20, 'selected'));
  const cell15 = cellNodes.find((node) => node.props['data-day'] === '2024-01-15');
  assert.ok(!hasClass(cell15, 'selected'));
  const chips15 = findAllTreeNodes(cell15, (node) => node.type === 'button' && hasClass(node, 'calendar-chip'));
  assert.equal(chips15.length, T.CALENDAR_CELL_VISIBLE_EVENTS);
  assert.ok(JSON.stringify(chips15[0]).includes('Conference'));
  assert.ok(JSON.stringify(chips15[1]).includes('Meeting 1'));
  assert.ok(JSON.stringify(chips15[2]).includes('Meeting 2'));
  const more15 = findTreeNode(cell15, (node) => node.type === 'button' && hasClass(node, 'calendar-more'));
  assert.ok(more15);
  assert.ok(JSON.stringify(more15).includes(T.t('calendar.more', { count: 3 })));

  // Clicking a day selects it and fills the agenda with every event for that day.
  cell15.props.onClick();
  state = ui.getSnapshot();
  assert.equal(state.calendar.selectedDay, '2024-01-15');
  view = T.CalendarView({ state });
  const selectedCell15 = findAllTreeNodes(view, (node) => node.props && node.props['data-day'] === '2024-01-15')[0];
  assert.ok(hasClass(selectedCell15, 'selected'));
  const agendaItems = findAllTreeNodes(view, (node) => hasClass(node, 'agenda-item'));
  assert.equal(agendaItems.length, 6);
  const agendaText = JSON.stringify(agendaItems);
  assert.ok(agendaText.includes('Conference'));
  assert.ok(agendaText.includes('Meeting 1'));
  assert.ok(agendaText.includes('Meeting 5'));
  assert.ok(agendaText.includes('Room A'));
  assert.ok(agendaText.includes(dict['calendar.allDay']));
  assert.ok(agendaText.includes(T.calendarTimeOf(new Date(2024, 0, 15, 9, 0))));
  assert.ok(findAllTreeNodes(view, (node) => node.type === 'button' && String(node.props?.['aria-label'] || '').startsWith(`${dict['calendar.edit']}: `)).length >= 6);
  assert.ok(findAllTreeNodes(view, (node) => node.type === 'button' && String(node.props?.['aria-label'] || '').startsWith(`${dict['calendar.delete']}: `)).length >= 6);

  // Clicking an event chip loads the master event and opens the editor.
  const chipMeeting1 = chips15[1];
  chipMeeting1.props.onClick({ stopPropagation() {} });
  await tick(20);
  state = ui.getSnapshot();
  assert.equal(state.calendar.editor.open, true);
  assert.equal(state.calendar.editor.mode, 'edit');
  assert.equal(state.calendar.editor.id, 'm1');
  assert.equal(state.calendar.editor.title, 'Meeting 1');
  assert.equal(state.calendar.editor.description, 'Full description');
  assert.equal(state.calendar.editor.start, '2024-01-15T09:00');
  assert.equal(state.calendar.editor.end, '2024-01-15T10:00');
  const eventCall = calls.find((call) => call.pathname.endsWith('/api/calendar/event'));
  assert.equal(eventCall.query.get('id'), 'm1');
  actions.closeCalendarEditor();

  // A day's + button opens a new event prefilled 09:00–10:00 local on that day.
  const cell18 = findAllTreeNodes(view, (node) => node.props && node.props['data-day'] === '2024-01-18')[0];
  const addButton = findTreeNode(cell18, (node) => node.type === 'button' && hasClass(node, 'calendar-day-add'));
  assert.ok(addButton);
  assert.ok(String(addButton.props['aria-label']).includes('2024-01-18'));
  addButton.props.onClick({ stopPropagation() {} });
  state = ui.getSnapshot();
  assert.equal(state.calendar.editor.open, true);
  assert.equal(state.calendar.editor.mode, 'create');
  assert.equal(state.calendar.editor.start, '2024-01-18T09:00');
  assert.equal(state.calendar.editor.end, '2024-01-18T10:00');
  actions.closeCalendarEditor();

  // The header New event button prefills the selected day.
  const headerNew = findTreeNode(view, (node) => node.type === 'button' && hasClass(node, 'calendar-new'));
  assert.ok(headerNew);
  headerNew.props.onClick();
  state = ui.getSnapshot();
  assert.equal(state.calendar.editor.open, true);
  assert.equal(state.calendar.editor.start, '2024-01-15T09:00');
  assert.equal(state.calendar.editor.end, '2024-01-15T10:00');
  actions.closeCalendarEditor();

  // Loading, empty and error states.
  const loadingView = T.CalendarView({ state: { ...state, calendar: { ...state.calendar, loading: true, events: [] } } });
  assert.ok(JSON.stringify(loadingView).includes(dict['calendar.loading']));
  const emptyView = T.CalendarView({
    state: { ...state, calendar: { ...state.calendar, loading: false, loaded: true, error: null, events: [], selectedDay: '2024-01-15' } },
  });
  assert.ok(JSON.stringify(emptyView).includes(dict['calendar.emptyMonth']));
  assert.ok(JSON.stringify(emptyView).includes(dict['calendar.noEvents']));

  ui.set((prev) => ({ ...prev, calendar: { ...prev.calendar, error: { code: 'INTERNAL', message: 'boom' }, events: [] } }));
  const errorView = T.CalendarView({ state: ui.getSnapshot() });
  assert.ok(JSON.stringify(errorView).includes(dict['calendar.loadErrorTitle']));
  const retry = findTreeNode(errorView, (node) => node.type === 'button' && JSON.stringify(node.children).includes(dict['list.retry']));
  assert.ok(retry);
  retry.props.onClick();
  await tick(20);
  state = ui.getSnapshot();
  assert.equal(state.calendar.error, null);
  assert.equal(state.calendar.events.length, 7);

  // Clicking the left-nav Calendar entry switches the view and loads the range; topbar refresh follows.
  const foldersTree = T.Folders({ state: { ...state, view: 'mail' } });
  const calendarNav = findTreeNode(foldersTree, (node) => (
    node.type === 'button' && JSON.stringify(node.children).includes(`"${dict['calendar.nav']}"`)
  ));
  assert.ok(calendarNav);
  calendarNav.props.onClick();
  await tick(20);
  assert.equal(ui.getSnapshot().view, 'calendar');
  const app = T.MailApp({ state: ui.getSnapshot() });
  const workspace = app.children.find((child) => child && child.props?.className?.includes('workspace'));
  assert.match(workspace.props.className, /calendar-mode/);
  assert.ok(workspace.children.some((child) => child && child.type === T.CalendarView));
  assert.equal(workspace.children.some((child) => child && child.type === T.Reader), false);
  const topbar = T.Topbar({ state: { ...ui.getSnapshot(), view: 'calendar' } });
  assert.ok(findTreeNode(topbar, (node) => node.type === 'button' && node.props?.title === dict['calendar.refresh']));
});

test('month navigation, Today and focusCalendarDay request the right ranges and selected days', async () => {
  const calls = [];
  const fetch = async (url, options = {}) => {
    const parsed = new URL(String(url));
    calls.push({ pathname: parsed.pathname, query: parsed.searchParams, method: options.method || 'GET' });
    if (parsed.pathname.endsWith('/api/calendar/events')) return json({ ok: true, events: [], total: 0, truncated: false });
    throw new Error(`unexpected request ${parsed.pathname}`);
  };
  const { plugin } = loadPlugin('en', { fetch });
  const T = plugin.__test;
  const { actions, ui } = T;
  setCalendarState(ui, { loaded: true, selectedDay: '2024-01-15' });
  actions.openCalendarView();
  await tick(20);
  let state = ui.getSnapshot();
  assert.equal(state.view, 'calendar');
  let last = calls.filter((call) => call.pathname.endsWith('/api/calendar/events')).at(-1);
  assert.ok(last);
  assert.equal(last.query.get('start'), new Date(2024, 0, 1).toISOString());
  assert.equal(last.query.get('end'), new Date(2024, 1, 12).toISOString());

  actions.shiftCalendarMonth(1);
  state = ui.getSnapshot();
  assert.equal(state.calendar.year, 2024);
  assert.equal(state.calendar.month, 1);
  assert.equal(state.calendar.selectedDay, '2024-02-01');
  await tick(20);
  last = calls.filter((call) => call.pathname.endsWith('/api/calendar/events')).at(-1);
  assert.equal(last.query.get('start'), new Date(2024, 0, 29).toISOString());
  assert.equal(last.query.get('end'), new Date(2024, 2, 11).toISOString());

  actions.shiftCalendarMonth(-1);
  state = ui.getSnapshot();
  assert.equal(state.calendar.year, 2024);
  assert.equal(state.calendar.month, 0);
  assert.equal(state.calendar.selectedDay, '2024-01-01');
  await tick(20);

  actions.shiftCalendarMonth(-1);
  state = ui.getSnapshot();
  assert.equal(state.calendar.year, 2023);
  assert.equal(state.calendar.month, 11);
  assert.equal(state.calendar.selectedDay, '2023-12-01');
  await tick(20);

  actions.goToCalendarToday();
  state = ui.getSnapshot();
  const now = new Date();
  assert.equal(state.calendar.year, now.getFullYear());
  assert.equal(state.calendar.month, now.getMonth());
  assert.equal(state.calendar.selectedDay, T.calendarDateKey(now));
  await tick(20);
  last = calls.filter((call) => call.pathname.endsWith('/api/calendar/events')).at(-1);
  const todayGrid = T.calendarMonthGrid(now.getFullYear(), now.getMonth());
  assert.equal(last.query.get('start'), todayGrid.start.toISOString());
  assert.equal(last.query.get('end'), todayGrid.end.toISOString());

  actions.selectCalendarDay('bad');
  assert.equal(ui.getSnapshot().calendar.selectedDay, T.calendarDateKey(now));
  actions.selectCalendarDay('2024-03-05');
  assert.equal(ui.getSnapshot().calendar.selectedDay, '2024-03-05');

  // focusCalendarDay stays in the visible grid or switches months for an outside day.
  setCalendarState(ui, { loaded: true, selectedDay: '2024-01-10' });
  assert.equal(actions.focusCalendarDay('2024-01-20'), false);
  assert.equal(ui.getSnapshot().calendar.selectedDay, '2024-01-20');
  assert.equal(actions.focusCalendarDay('2024-02-20'), true);
  state = ui.getSnapshot();
  assert.equal(state.calendar.year, 2024);
  assert.equal(state.calendar.month, 1);
  assert.equal(state.calendar.selectedDay, '2024-02-20');
});

test('the event editor validates, saves timed and all-day events, edits existing events and deletes with confirmation', async () => {
  const calls = [];
  let events = [
    {
      id: 'evt-1',
      uid: 'uid-1',
      title: 'Existing',
      description: 'Old description',
      location: 'HQ',
      start: new Date(2024, 0, 15, 9, 0).toISOString(),
      end: new Date(2024, 0, 15, 10, 0).toISOString(),
      allDay: false,
      rrule: '',
      attendees: [],
      organizer: null,
      source: 'local',
      createdAt: '',
      updatedAt: '',
    },
  ];
  let nextId = 1;
  let failSave = false;
  const fetch = async (url, options = {}) => {
    const parsed = new URL(String(url));
    const method = options.method || 'GET';
    let body = null;
    if (typeof options.body === 'string') body = JSON.parse(options.body);
    calls.push({ pathname: parsed.pathname, query: parsed.searchParams, method, body });
    if (parsed.pathname.endsWith('/api/calendar/events')) {
      return json({ ok: true, events: events.slice(), total: events.length, truncated: false });
    }
    if (parsed.pathname.endsWith('/api/calendar/event')) {
      const id = parsed.searchParams.get('id');
      const found = events.find((event) => event.id === id);
      if (!found) return json({ ok: false, error: { code: 'CALENDAR_NOT_FOUND', message: 'missing' } }, { ok: false, status: 404 });
      return json({ ok: true, event: found });
    }
    if (parsed.pathname.endsWith('/api/calendar/save')) {
      if (failSave) return json({ ok: false, error: { code: 'MAIL_INVALID', message: 'refused' } }, { ok: false, status: 400 });
      let saved;
      if (body.id) {
        const existing = events.find((event) => event.id === body.id);
        saved = { ...(existing || { id: body.id }), ...body, updatedAt: '2024-01-01T00:00:00.000Z' };
        events = events.map((event) => (event.id === body.id ? saved : event));
      } else {
        saved = { id: `new-${nextId++}`, uid: `uid-new-${nextId}`, rrule: '', attendees: [], organizer: null, source: 'local', ...body };
        events = [...events, saved];
      }
      return json({ ok: true, event: saved });
    }
    if (parsed.pathname.endsWith('/api/calendar/delete')) {
      events = events.filter((event) => event.id !== body.id);
      return json({ ok: true, removed: true });
    }
    throw new Error(`unexpected request ${method} ${parsed.pathname}`);
  };
  const { plugin } = loadPlugin('en', { fetch });
  const T = plugin.__test;
  const { actions, ui } = T;
  const dict = T.dictionaries.en;
  setCalendarState(ui, { loaded: true, selectedDay: '2024-01-10', events: events.slice() });

  // New timed event: the modal prefills 09:00–10:00 on the chosen day.
  actions.openCalendarEditor({ dayKey: '2024-01-18' });
  let state = ui.getSnapshot();
  assert.equal(state.calendar.editor.open, true);
  assert.equal(state.calendar.editor.mode, 'create');
  assert.equal(state.calendar.editor.start, '2024-01-18T09:00');
  assert.equal(state.calendar.editor.end, '2024-01-18T10:00');
  let editorTree = T.CalendarEditor({ state });
  assert.ok(JSON.stringify(editorTree).includes(dict['calendar.newTitle']));
  assert.equal(findTreeNode(editorTree, (node) => node.type === 'button' && hasClass(node, 'calendar-delete')), null);
  assert.equal(findTreeNode(editorTree, (node) => node.type === 'select'), null);
  let dateInputs = findAllTreeNodes(editorTree, (node) => node.type === 'input' && node.props?.type === 'datetime-local');
  assert.equal(dateInputs.length, 2);
  assert.equal(dateInputs[0].props.value, '2024-01-18T09:00');
  assert.equal(dateInputs[1].props.value, '2024-01-18T10:00');
  assert.equal(findTreeNode(editorTree, (node) => node.type === 'input' && node.props?.type === 'checkbox').props.checked, false);
  assert.ok(findTreeNode(editorTree, (node) => node.type === 'input' && node.props?.placeholder === dict['calendar.titlePlaceholder']));

  // Client validation: title required, valid time, end after start; no API request before it passes.
  assert.equal(await actions.calendarSaveEvent(), false);
  assert.equal(ui.getSnapshot().calendar.editor.error, dict['calendar.needTitle']);
  assert.equal(calls.some((call) => call.pathname.endsWith('/api/calendar/save')), false);
  actions.setCalendarEditorField('title', 'Meeting');
  actions.setCalendarEditorField('start', 'not-a-time');
  assert.equal(await actions.calendarSaveEvent(), false);
  assert.equal(ui.getSnapshot().calendar.editor.error, dict['calendar.invalidTime']);
  actions.setCalendarEditorField('start', '2024-01-18T10:00');
  actions.setCalendarEditorField('end', '2024-01-18T09:00');
  assert.equal(await actions.calendarSaveEvent(), false);
  assert.equal(ui.getSnapshot().calendar.editor.error, dict['calendar.endAfterStart']);
  assert.equal(calls.some((call) => call.pathname.endsWith('/api/calendar/save')), false);

  // Valid timed save sends ISO UTC timestamps and no id for a new event.
  actions.setCalendarEditorField('start', '2024-01-18T09:30');
  actions.setCalendarEditorField('end', '2024-01-18T10:45');
  actions.setCalendarEditorField('location', 'Room 1');
  actions.setCalendarEditorField('description', 'Notes');
  assert.equal(await actions.calendarSaveEvent(), true);
  await tick(20);
  state = ui.getSnapshot();
  let saveCall = calls.find((call) => call.pathname.endsWith('/api/calendar/save'));
  assert.deepEqual(saveCall.body, {
    title: 'Meeting',
    start: new Date('2024-01-18T09:30').toISOString(),
    end: new Date('2024-01-18T10:45').toISOString(),
    allDay: false,
    location: 'Room 1',
    description: 'Notes',
  });
  assert.equal(state.calendar.editor.open, false);
  assert.equal(state.calendar.selectedDay, '2024-01-18');
  assert.equal(state.toast.message, dict['calendar.saved']);
  assert.ok(state.calendar.events.some((event) => event.title === 'Meeting'));
  assert.ok(calls.filter((call) => call.pathname.endsWith('/api/calendar/events')).length >= 1);

  // All-day events use date inputs, an exclusive end and date-key payload values.
  actions.openCalendarEditor({ dayKey: '2024-01-20' });
  actions.toggleCalendarEditorAllDay(true);
  state = ui.getSnapshot();
  assert.equal(state.calendar.editor.allDay, true);
  assert.equal(state.calendar.editor.start, '2024-01-20');
  assert.equal(state.calendar.editor.end, '2024-01-21');
  editorTree = T.CalendarEditor({ state });
  assert.ok(JSON.stringify(editorTree).includes(dict['calendar.allDayHint']));
  assert.equal(findAllTreeNodes(editorTree, (node) => node.type === 'input' && node.props?.type === 'date').length, 2);
  actions.setCalendarEditorField('title', 'Holiday');
  actions.setCalendarEditorField('end', '2024-01-20');
  assert.equal(await actions.calendarSaveEvent(), false);
  assert.equal(ui.getSnapshot().calendar.editor.error, dict['calendar.endAfterStart']);
  actions.setCalendarEditorField('end', '2024-01-22');
  assert.equal(await actions.calendarSaveEvent(), true);
  await tick(20);
  saveCall = calls.filter((call) => call.pathname.endsWith('/api/calendar/save')).at(-1);
  assert.deepEqual(saveCall.body, {
    title: 'Holiday',
    start: '2024-01-20',
    end: '2024-01-22',
    allDay: true,
    location: '',
    description: '',
  });
  assert.equal(ui.getSnapshot().calendar.selectedDay, '2024-01-20');

  // Toggling all-day back off converts the inclusive last day into a timed range.
  actions.openCalendarEditor({ dayKey: '2024-01-20' });
  actions.toggleCalendarEditorAllDay(true);
  actions.toggleCalendarEditorAllDay(false);
  state = ui.getSnapshot();
  assert.equal(state.calendar.editor.allDay, false);
  assert.equal(state.calendar.editor.start, '2024-01-20T09:00');
  assert.equal(state.calendar.editor.end, '2024-01-20T10:00');
  actions.closeCalendarEditor();

  // Existing event: loading state, prefill, delete button and id on update.
  const opening = actions.openCalendarEventEditor('evt-1');
  state = ui.getSnapshot();
  assert.equal(state.calendar.editor.open, true);
  assert.equal(state.calendar.editor.loading, true);
  assert.equal(state.calendar.editor.id, 'evt-1');
  const loadingTree = T.CalendarEditor({ state });
  assert.ok(JSON.stringify(loadingTree).includes(dict['calendar.loadingEvent']));
  await opening;
  await tick(10);
  state = ui.getSnapshot();
  assert.equal(state.calendar.editor.loading, false);
  assert.equal(state.calendar.editor.mode, 'edit');
  assert.equal(state.calendar.editor.title, 'Existing');
  assert.equal(state.calendar.editor.start, '2024-01-15T09:00');
  assert.equal(state.calendar.editor.end, '2024-01-15T10:00');
  assert.equal(state.calendar.editor.location, 'HQ');
  assert.equal(state.calendar.editor.description, 'Old description');
  assert.equal(calls.some((call) => call.pathname.endsWith('/api/calendar/event') && call.query.get('id') === 'evt-1' && call.method === 'GET'), true);
  editorTree = T.CalendarEditor({ state });
  assert.ok(JSON.stringify(editorTree).includes(dict['calendar.editTitle']));
  const deleteButton = findTreeNode(editorTree, (node) => node.type === 'button' && hasClass(node, 'calendar-delete'));
  assert.ok(deleteButton);
  assert.ok(JSON.stringify(deleteButton).includes(dict['calendar.delete']));

  actions.setCalendarEditorField('title', 'Updated');
  assert.equal(await actions.calendarSaveEvent(), true);
  await tick(20);
  saveCall = calls.filter((call) => call.pathname.endsWith('/api/calendar/save')).at(-1);
  assert.equal(saveCall.body.id, 'evt-1');
  assert.equal(saveCall.body.title, 'Updated');
  assert.equal(saveCall.body.location, 'HQ');
  assert.equal(saveCall.body.description, 'Old description');
  assert.equal(saveCall.body.start, new Date('2024-01-15T09:00').toISOString());
  assert.deepEqual(Object.keys(saveCall.body).sort(), ['allDay', 'description', 'end', 'id', 'location', 'start', 'title']);
  assert.equal(ui.getSnapshot().calendar.editor.open, false);

  // Server validation errors stay inline in the open editor and toast.
  failSave = true;
  await actions.openCalendarEventEditor('evt-1');
  actions.setCalendarEditorField('title', 'Refused');
  assert.equal(await actions.calendarSaveEvent(), false);
  state = ui.getSnapshot();
  assert.equal(state.calendar.editor.open, true);
  assert.equal(state.calendar.editor.busy, false);
  assert.equal(state.calendar.editor.error, dict['error.MAIL_INVALID']);
  assert.equal(state.toast.message, T.t('calendar.saveFailed', { message: dict['error.MAIL_INVALID'] }));
  assert.equal(state.toast.error, true);
  failSave = false;
  actions.closeCalendarEditor();

  // Delete uses the in-app confirm dialog; cancelling keeps the event, confirming deletes it.
  await actions.openCalendarEventEditor('evt-1');
  const cancelled = actions.deleteCalendarEvent('evt-1', 'Updated');
  state = ui.getSnapshot();
  assert.equal(state.dialog.title, dict['calendar.deleteTitle']);
  assert.equal(state.dialog.body, T.t('calendar.deleteBody', { title: 'Updated' }));
  assert.equal(state.dialog.confirm, dict['calendar.delete']);
  assert.equal(state.dialog.danger, true);
  actions.cancelDialog();
  assert.equal(await cancelled, false);
  assert.equal(calls.some((call) => call.pathname.endsWith('/api/calendar/delete')), false);
  assert.equal(ui.getSnapshot().calendar.editor.open, true);

  const deleting = actions.deleteCalendarEvent('evt-1', 'Updated');
  actions.confirmDialog();
  assert.equal(await deleting, true);
  await tick(20);
  state = ui.getSnapshot();
  const deleteCall = calls.find((call) => call.pathname.endsWith('/api/calendar/delete'));
  assert.deepEqual(deleteCall.body, { id: 'evt-1' });
  assert.equal(state.calendar.editor.open, false);
  assert.equal(state.toast.message, dict['calendar.deleted']);
  assert.equal(state.calendar.events.some((event) => event.id === 'evt-1'), false);

  // Opening a missing event closes the editor and reports the failure.
  await actions.openCalendarEventEditor('missing');
  state = ui.getSnapshot();
  assert.equal(state.calendar.editor.open, false);
  assert.equal(state.toast.message, T.t('calendar.loadEventFailed', { message: dict['error.CALENDAR_NOT_FOUND'] }));
  assert.equal(state.toast.error, true);
});

test('import reads an .ics file, guards size and errors, and export downloads the returned calendar', async () => {
  const calls = [];
  let failImport = false;
  let failExport = false;
  let importResult = { ok: true, imported: 2, updated: 1, skipped: 3 };
  const fetch = async (url, options = {}) => {
    const parsed = new URL(String(url));
    const method = options.method || 'GET';
    let body = null;
    if (typeof options.body === 'string') body = JSON.parse(options.body);
    calls.push({ pathname: parsed.pathname, method, body });
    if (parsed.pathname.endsWith('/api/calendar/events')) return json({ ok: true, events: [], total: 0, truncated: false });
    if (parsed.pathname.endsWith('/api/calendar/import')) {
      if (failImport) return json({ ok: false, error: { code: 'MAIL_INVALID', message: 'bad ics' } }, { ok: false, status: 400 });
      return json(importResult);
    }
    if (parsed.pathname.endsWith('/api/calendar/export')) {
      if (failExport) return json({ ok: false, error: { code: 'INTERNAL', message: 'x' } }, { ok: false, status: 500 });
      return json({ ok: true, ics: 'BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n', filename: 'dsh-flash-mail-calendar.ics' });
    }
    throw new Error(`unexpected request ${method} ${parsed.pathname}`);
  };
  const anchors = [];
  const fakeDocument = {
    body: {
      children: [],
      appendChild(node) {
        this.children.push(node);
      },
      removeChild(node) {
        const index = this.children.indexOf(node);
        if (index >= 0) this.children.splice(index, 1);
      },
    },
    createElement(tag) {
      const node = {
        tagName: String(tag).toUpperCase(),
        href: '',
        download: '',
        clicked: false,
        click() {
          this.clicked = true;
        },
        remove() {
          const index = fakeDocument.body.children.indexOf(this);
          if (index >= 0) fakeDocument.body.children.splice(index, 1);
        },
      };
      anchors.push(node);
      return node;
    },
  };
  const { plugin } = loadPlugin('en', { fetch, Blob, document: fakeDocument });
  const T = plugin.__test;
  const { actions, ui } = T;
  const dict = T.dictionaries.en;
  setCalendarState(ui, { loaded: true });
  const eventsCallsBefore = () => calls.filter((call) => call.pathname.endsWith('/api/calendar/events')).length;

  const file = { name: 'calendar.ics', size: 100, text: async () => 'BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n' };
  const before = eventsCallsBefore();
  assert.equal(await actions.importCalendarFile([file]), true);
  await tick(20);
  const importCall = calls.find((call) => call.pathname.endsWith('/api/calendar/import'));
  assert.equal(importCall.method, 'POST');
  assert.deepEqual(importCall.body, { ics: 'BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n' });
  assert.equal(ui.getSnapshot().toast.message, T.t('calendar.imported', { imported: 2, updated: 1, skipped: 3 }));
  assert.equal(ui.getSnapshot().calendar.importing, false);
  assert.equal(eventsCallsBefore(), before + 1);

  // Files over the client limit are rejected before reading or posting.
  const huge = { name: 'huge.ics', size: T.CALENDAR_IMPORT_MAX_BYTES + 1, text: async () => '' };
  const importsBefore = calls.filter((call) => call.pathname.endsWith('/api/calendar/import')).length;
  assert.equal(await actions.importCalendarFile([huge]), false);
  assert.equal(calls.filter((call) => call.pathname.endsWith('/api/calendar/import')).length, importsBefore);
  assert.equal(ui.getSnapshot().toast.message, dict['calendar.importTooLarge']);
  assert.equal(ui.getSnapshot().toast.error, true);

  failImport = true;
  assert.equal(await actions.importCalendarFile([file]), false);
  assert.equal(ui.getSnapshot().calendar.importing, false);
  assert.equal(ui.getSnapshot().toast.message, T.t('calendar.importFailed', { message: dict['error.MAIL_INVALID'] }));
  assert.equal(ui.getSnapshot().toast.error, true);
  failImport = false;
  const importsAfterFailure = calls.filter((call) => call.pathname.endsWith('/api/calendar/import')).length;

  // The view exposes a hidden .ics file input and routes its change through the import action.
  const view = T.CalendarView({ state: ui.getSnapshot() });
  const fileInput = findTreeNode(view, (node) => node.type === 'input' && node.props?.type === 'file');
  assert.ok(fileInput);
  assert.equal(fileInput.props.accept, '.ics,text/calendar');
  assert.equal(fileInput.props.className, 'calendar-file');
  const target = { files: [file], value: 'calendar.ics' };
  fileInput.props.onChange({ target });
  await tick(20);
  assert.equal(target.value, '');
  assert.equal(calls.filter((call) => call.pathname.endsWith('/api/calendar/import')).length, importsAfterFailure + 1);

  // Export downloads the returned ICS through a temporary anchor.
  assert.equal(await actions.exportCalendar(), true);
  await tick(20);
  const exportCall = calls.find((call) => call.pathname.endsWith('/api/calendar/export'));
  assert.equal(exportCall.method, 'GET');
  assert.equal(anchors.length, 1);
  assert.equal(anchors[0].tagName, 'A');
  assert.equal(anchors[0].download, 'dsh-flash-mail-calendar.ics');
  assert.equal(anchors[0].clicked, true);
  assert.ok(anchors[0].href.startsWith('blob:'));
  assert.equal(fakeDocument.body.children.length, 0);
  assert.equal(ui.getSnapshot().calendar.exporting, false);
  assert.equal(ui.getSnapshot().toast.message, T.t('calendar.exported', { filename: 'dsh-flash-mail-calendar.ics' }));

  failExport = true;
  assert.equal(await actions.exportCalendar(), false);
  assert.equal(anchors.length, 1);
  assert.equal(ui.getSnapshot().calendar.exporting, false);
  assert.equal(ui.getSnapshot().toast.message, T.t('calendar.exportFailed', { message: dict['error.INTERNAL'] }));
  assert.equal(ui.getSnapshot().toast.error, true);
});

test('calendar copy and wiring keep the client rules', () => {
  const en = loadPlugin('en').plugin.__test;
  const zh = loadPlugin('zh').plugin.__test;
  const dictsEn = en.dictionaries.en;
  const dictsZh = zh.dictionaries.zh;
  assert.deepEqual(Object.keys(dictsEn).sort(), Object.keys(dictsZh).sort());
  const calendarKeys = Object.keys(dictsEn).filter((key) => key.startsWith('calendar.')).sort();
  assert.ok(calendarKeys.length >= 50);
  for (const key of calendarKeys) assert.ok(dictsZh[key], `missing Chinese calendar copy for ${key}`);
  assert.equal(en.t('calendar.nav'), 'Calendar');
  assert.equal(zh.t('calendar.nav'), '日历');
  assert.equal(en.t('calendar.today'), 'Today');
  assert.equal(zh.t('calendar.today'), '今天');
  assert.equal(en.t('calendar.more', { count: 2 }), '+2 more');
  assert.equal(zh.t('calendar.more', { count: 2 }), '+2 项');
  assert.equal(en.t('calendar.imported', { imported: 1, updated: 2, skipped: 3 }), 'Imported 1, updated 2, skipped 3');
  assert.equal(zh.t('calendar.endAfterStart'), '结束时间必须晚于开始时间');
  assert.equal(en.t('calendar.deleteBody', { title: 'X' }), 'Delete “X”? This cannot be undone.');
  assert.equal(en.localizeError({ code: 'CALENDAR_NOT_FOUND' }), dictsEn['error.CALENDAR_NOT_FOUND']);
  assert.equal(zh.localizeError({ code: 'CALENDAR_NOT_FOUND' }), dictsZh['error.CALENDAR_NOT_FOUND']);

  const source = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8');
  for (const needle of [
    'function CalendarView',
    'function CalendarEditor',
    'function calendarMonthGrid',
    'function calendarEventsByDay',
    "api(`calendar/events?${params}`)",
    "api('calendar/save'",
    "api('calendar/delete'",
    "api('calendar/import'",
    "api('calendar/export')",
    'api(`calendar/event?id=${encodeURIComponent(eventId)}`)',
    "accept: '.ics,text/calendar'",
    "type: 'file'",
    'new Blob(',
    'URL.createObjectURL(',
    'anchor.download = filename',
    'type: editor.allDay ? \'date\' : \'datetime-local\'',
    "openCalendarView",
    'openCalendarEditor({ dayKey: cell.key })',
  ]) {
    assert.ok(source.includes(needle), `client.js is missing ${needle}`);
  }
  assert.equal((source.match(/dangerouslySetInnerHTML/g) || []).length, 1);
  assert.match(source, /dangerouslySetInnerHTML:\s*\{\s*__html:\s*sanitizeHtml\(message\.body\)\s*\}/);
  assert.doesNotMatch(source, /window\.(?:alert|confirm|prompt)\b/);
  assert.doesNotMatch(source, /\b(?:alert|confirm|prompt)\s*\(/);
  assert.doesNotMatch(source, /\bh\(\s*['"]select['"]/);
  assert.doesNotMatch(source, /createElement\(\s*['"]select['"]/);
  assert.doesNotMatch(source, /position:\s*['"]fixed['"]/);
  assert.doesNotMatch(source, /\bh\(\s*['"]iframe['"]/);
  assert.doesNotMatch(source, /postMessage/);
  assert.doesNotMatch(source, /shell\.bottom/);
});
