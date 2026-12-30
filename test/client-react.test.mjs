// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Martin
// Modified 2026-12-21: helpers, dictionaries and sanitizer wiring for the React panel.
// Modified 2026-12-22: DSH token/typography assertions and star/connection copy.
// Modified 2026-12-22: receive/folder-tag dictionary extras.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

function interpolate(template, params) {
  if (!params) return template;
  return String(template).replace(/\{(\w+)\}/g, (match, name) => (name in params ? String(params[name]) : match));
}

function loadPlugin(activeLanguage = 'en', options = {}) {
  let loaded;
  const active = activeLanguage;
  const sandbox = {
    URL,
    URLSearchParams,
    console,
    fetch: options.fetch,
    location: { origin: 'http://localhost', search: '' },
    window: { __ModuleLoader__: { load(module) { loaded = module; } } },
  };
  vm.runInNewContext(readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8'), sandbox);
  assert.ok(loaded);

  const fakeReact = {
    createElement: (type, props, ...children) => ({ type, props, children }),
    useState: (value) => [typeof value === 'function' ? value() : value, () => {}],
    useEffect: () => {},
    useRef: (value) => ({ current: value }),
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

function loadPublicDictionaries() {
  const sandbox = {
    location: { search: '' },
    navigator: { languages: ['en'] },
    URLSearchParams,
    window: {},
  };
  vm.runInNewContext(readFileSync(new URL('../public/i18n.js', import.meta.url), 'utf8'), sandbox);
  return sandbox.window.MailI18n.dictionaries;
}

test('embedded dictionaries match public/i18n.js and have identical en/zh keys', () => {
  const publicDicts = loadPublicDictionaries();
  const { plugin } = loadPlugin('en');
  const dicts = plugin.__test.dictionaries;

  assert.deepEqual(Object.keys(dicts.en).sort(), Object.keys(dicts.zh).sort());
  for (const language of ['en', 'zh']) {
    for (const [key, value] of Object.entries(publicDicts[language])) {
      assert.equal(
        dicts[language][key],
        value,
        `embedded ${language} dictionary differs from public/i18n.js for ${key}`,
      );
    }
  }
  const extraEn = Object.keys(dicts.en).filter((key) => !(key in publicDicts.en)).sort();
  const extraZh = Object.keys(dicts.zh).filter((key) => !(key in publicDicts.zh)).sort();
  assert.deepEqual(extraEn, extraZh);
  assert.deepEqual(extraEn, [
    'audit.approvalAllowed',
    'audit.approvalDenied',
    'audit.approvalSection',
    'audit.approvalUnknownTool',
    'audit.attachments',
    'audit.count',
    'audit.emptyHint',
    'audit.emptyTitle',
    'audit.errorHint',
    'audit.errorTitle',
    'audit.loading',
    'audit.nav',
    'audit.note',
    'audit.refresh',
    'audit.sendSection',
    'audit.sourceDirect',
    'audit.sourceDraft',
    'audit.sourceScheduled',
    'audit.statusFailed',
    'audit.statusSending',
    'audit.statusSent',
    'audit.title',
    'badge.unread',
    'calendar.allDay',
    'calendar.allDayHint',
    'calendar.allDayRange',
    'calendar.delete',
    'calendar.deleteBody',
    'calendar.deleteFailed',
    'calendar.deleteTitle',
    'calendar.deleted',
    'calendar.deleting',
    'calendar.descriptionPlaceholder',
    'calendar.edit',
    'calendar.editTitle',
    'calendar.emptyMonth',
    'calendar.endAfterStart',
    'calendar.export',
    'calendar.exportFailed',
    'calendar.exported',
    'calendar.exporting',
    'calendar.fieldDescription',
    'calendar.fieldEnd',
    'calendar.fieldLocation',
    'calendar.fieldStart',
    'calendar.fieldTitle',
    'calendar.import',
    'calendar.importFailed',
    'calendar.importTooLarge',
    'calendar.imported',
    'calendar.importing',
    'calendar.invalidTime',
    'calendar.loadErrorTitle',
    'calendar.loadEventFailed',
    'calendar.loading',
    'calendar.loadingEvent',
    'calendar.locationPlaceholder',
    'calendar.more',
    'calendar.nav',
    'calendar.needTitle',
    'calendar.newEvent',
    'calendar.newOnDay',
    'calendar.newTitle',
    'calendar.nextMonth',
    'calendar.noEvents',
    'calendar.prevMonth',
    'calendar.recurring',
    'calendar.refresh',
    'calendar.save',
    'calendar.saveFailed',
    'calendar.saved',
    'calendar.saving',
    'calendar.title',
    'calendar.titlePlaceholder',
    'calendar.today',
    'calendar.untitled',
    'chat.close',
    'chat.connecting',
    'chat.createFailed',
    'chat.emptyHint',
    'chat.fallbackBody',
    'chat.fallbackPlaceholder',
    'chat.fallbackSend',
    'chat.fallbackTitle',
    'chat.fallbackUnavailable',
    'chat.guideFilled',
    'chat.guideHint',
    'chat.guideReply',
    'chat.guideSummary',
    'chat.guideTodos',
    'chat.guidesLabel',
    'chat.label',
    'chat.open',
    'chat.openInMain',
    'chat.openInMainFailed',
    'chat.subtitle',
    'chat.title',
    'chat.unavailable',
    'cmd.mail.description',
    'cmd.mail.label',
    'cmd.mailPick.description',
    'cmd.mailPick.empty',
    'cmd.mailPick.label',
    'cmd.mailPick.noResults',
    'cmd.mailPick.placeholder',
    'cmd.mailSync.description',
    'cmd.mailSync.label',
    'compose.addressDuplicate',
    'compose.addressInvalid',
    'compose.addressLimit',
    'compose.attachCountError',
    'compose.attachDragHint',
    'compose.attachDrop',
    'compose.attachFiles',
    'compose.attachSizeError',
    'compose.attachTotalError',
    'compose.attachmentHint',
    'compose.attachmentReminder',
    'compose.attachmentTooLarge',
    'compose.attachments',
    'compose.bcc',
    'compose.bccHint',
    'compose.bccPlaceholder',
    'compose.ccPlaceholder',
    'compose.closeBlockedBySend',
    'compose.collapseField',
    'compose.continueEdit',
    'compose.discardBody',
    'compose.discardEdit',
    'compose.discardTitle',
    'compose.dismiss',
    'compose.draftAutoSaved',
    'compose.draftSaved',
    'compose.draftSavedNotice',
    'compose.editTitle',
    'compose.errorRegion',
    'compose.extraCollapse',
    'compose.extraLockedHint',
    'compose.extraOptions',
    'compose.fieldCount',
    'compose.footerInfo',
    'compose.footerInfoTitle',
    'compose.fromLabel',
    'compose.hideField',
    'compose.htmlSource',
    'compose.insertSignature',
    'compose.modeMenu',
    'compose.modeSwitchBody',
    'compose.modeSwitchConfirm',
    'compose.modeSwitchTitle',
    'compose.more',
    'compose.needValidRecipient',
    'compose.noSignature',
    'compose.noSignatureOption',
    'compose.pickerAddCount',
    'compose.pickerAlreadyAdded',
    'compose.pickerEmpty',
    'compose.pickerLoadFailed',
    'compose.pickerLoading',
    'compose.pickerNoResults',
    'compose.pickerOpen',
    'compose.pickerRetry',
    'compose.pickerSearchPlaceholder',
    'compose.pickerSelected',
    'compose.pickerTitle.bcc',
    'compose.pickerTitle.cc',
    'compose.pickerTitle.to',
    'compose.quickLoadFailed',
    'compose.quoteCollapsed',
    'compose.quoteForwardDate',
    'compose.quoteForwardFrom',
    'compose.quoteForwardHeader',
    'compose.quoteForwardSubject',
    'compose.quoteForwardTo',
    'compose.quoteHide',
    'compose.quoteNoBody',
    'compose.quoteReplyHeader',
    'compose.quoteShow',
    'compose.quoteTitle',
    'compose.recipients',
    'compose.reminderAdd',
    'compose.reminderSchedule',
    'compose.reminderSend',
    'compose.removeAttachment',
    'compose.removeAttachmentFailed',
    'compose.removeRecipient',
    'compose.retrySave',
    'compose.saveDraft',
    'compose.saveDraftFailed',
    'compose.savingDraft',
    'compose.schedule',
    'compose.scheduleBody',
    'compose.scheduleButton',
    'compose.scheduleCancel',
    'compose.scheduleConfirm',
    'compose.scheduleCustom',
    'compose.scheduleFailed',
    'compose.scheduleInvalid',
    'compose.scheduleLocalZone',
    'compose.schedulePopoverTitle',
    'compose.schedulePreset10m',
    'compose.schedulePreset1h',
    'compose.schedulePresetTomorrow',
    'compose.scheduleRangeHint',
    'compose.scheduleTimezone',
    'compose.scheduleTitle',
    'compose.scheduled',
    'compose.scheduling',
    'compose.sendingButton',
    'compose.sentSeparate',
    'compose.separate',
    'compose.separateAllFailed',
    'compose.separateHint',
    'compose.separateNoSchedule',
    'compose.separatePartial',
    'compose.shortcutSendHint',
    'compose.signatureAlready',
    'compose.signatureMenu',
    'compose.sourceExit',
    'compose.sourcePlaceholder',
    'compose.sourceView',
    'compose.switchHtml',
    'compose.switchPlain',
    'compose.titleForward',
    'compose.titleReply',
    'compose.titleReplyAll',
    'compose.toPlaceholder',
    'compose.tooManyAttachments',
    'compose.uploadBlocked',
    'compose.uploadFailed',
    'compose.uploadQueued',
    'compose.uploadSomeFailed',
    'compose.uploading',
    'compose.uploadingProgress',
    'connection.connected',
    'connection.disconnected',
    'connection.notConfigured',
    'connection.unknown',
    'contacts.add',
    'contacts.addTitle',
    'contacts.allGroups',
    'contacts.company',
    'contacts.companyPlaceholder',
    'contacts.delete',
    'contacts.deleteBody',
    'contacts.deleteTitle',
    'contacts.edit',
    'contacts.editTitle',
    'contacts.email',
    'contacts.emailInvalid',
    'contacts.emailPlaceholder',
    'contacts.emptyGroupHint',
    'contacts.emptyGroupTitle',
    'contacts.emptyHint',
    'contacts.emptySearchHint',
    'contacts.emptySearchTitle',
    'contacts.emptyTitle',
    'contacts.errorHint',
    'contacts.errorTitle',
    'contacts.group',
    'contacts.groupPlaceholder',
    'contacts.groupsLabel',
    'contacts.lastSeen',
    'contacts.loadMore',
    'contacts.loading',
    'contacts.name',
    'contacts.namePlaceholder',
    'contacts.phone',
    'contacts.phonePlaceholder',
    'contacts.refresh',
    'contacts.removeFailed',
    'contacts.removed',
    'contacts.save',
    'contacts.saved',
    'contacts.saving',
    'contacts.searchLabel',
    'contacts.searchPlaceholder',
    'contacts.sourceAuto',
    'contacts.sourceManual',
    'contacts.suggestEmpty',
    'contacts.suggestError',
    'contacts.suggestLoading',
    'contacts.title',
    'contacts.titleField',
    'contacts.titlePlaceholder',
    'contacts.total',
    'contacts.uses',
    'dialog.deleteHardBatch',
    'dialog.deleteHardBatchBody',
    'dialog.deleteHardBatchTitle',
    'dialog.emptyTrash',
    'dialog.emptyTrashBody',
    'dialog.emptyTrashTitle',
    'dialog.save',
    'drafts.attachmentOne',
    'drafts.attachments',
    'drafts.bcc',
    'drafts.cc',
    'drafts.delete',
    'drafts.deleteBody',
    'drafts.deleteFailed',
    'drafts.deleteTitle',
    'drafts.deleted',
    'drafts.deleting',
    'drafts.emptyHint',
    'drafts.emptyTitle',
    'drafts.errorHint',
    'drafts.errorTitle',
    'drafts.loading',
    'drafts.nav',
    'drafts.noRecipients',
    'drafts.noSubject',
    'drafts.open',
    'drafts.openFailed',
    'drafts.recipients',
    'drafts.refresh',
    'drafts.title',
    'drafts.total',
    'drafts.updated',
    'error.CALENDAR_NOT_FOUND',
    'error.CONTACT_EXISTS',
    'error.CONTACT_NOT_FOUND',
    'error.DRAFT_NOT_FOUND',
    'error.MAIL_UNSUPPORTED',
    'error.OFFICE_PREVIEW_BUSY',
    'error.OFFICE_PREVIEW_DISABLED',
    'error.OFFICE_PREVIEW_FAILED',
    'error.OFFICE_PREVIEW_NOT_OFFICE',
    'error.OFFICE_PREVIEW_TIMEOUT',
    'error.OFFICE_PREVIEW_TOO_LARGE',
    'error.OFFICE_PREVIEW_UNAVAILABLE',
    'error.OFFICE_PREVIEW_UNSUPPORTED',
    'error.SCHEDULE_CONFLICT',
    'error.SCHEDULE_NOT_FOUND',
    'folders.addTitle',
    'folders.collapse',
    'folders.create',
    'folders.createFailed',
    'folders.created',
    'folders.creating',
    'folders.custom',
    'folders.customEmpty',
    'folders.customTag',
    'folders.delete',
    'folders.deleteBody',
    'folders.deleteFailed',
    'folders.deleteTitle',
    'folders.deletedNotice',
    'folders.deleting',
    'folders.emptied',
    'folders.empty',
    'folders.emptyBody',
    'folders.emptyFailed',
    'folders.emptyTitle',
    'folders.emptyTrash',
    'folders.emptyTrashTitle',
    'folders.emptying',
    'folders.expand',
    'folders.invalidName',
    'folders.loadFailed',
    'folders.loading',
    'folders.manage',
    'folders.managerTitle',
    'folders.namePlaceholder',
    'folders.nameTooLong',
    'folders.needName',
    'folders.protected',
    'folders.rename',
    'folders.renameBody',
    'folders.renameConfirm',
    'folders.renameFailed',
    'folders.renameTitle',
    'folders.renamed',
    'folders.renaming',
    'folders.tools',
    'jump.accountMissing',
    'jump.confirmHint',
    'jump.confirmTitle',
    'jump.failed',
    'jump.invalid',
    'jump.mismatch',
    'list.bulkActions',
    'list.clearSelection',
    'list.delete',
    'list.deletePermanent',
    'list.markAllReadShort',
    'list.markAllReadTitle',
    'list.markRead',
    'list.markUnread',
    'list.moveTo',
    'list.pop3Note',
    'list.restore',
    'list.rowMenu',
    'list.selectAll',
    'list.selectMessage',
    'list.selectedCount',
    'list.undo',
    'list.undoDeleted',
    'list.undoDismiss',
    'message.delete',
    'message.deletePermanent',
    'message.markRead',
    'message.markSpam',
    'message.markUnread',
    'message.moveTo',
    'message.quickActionFailed',
    'message.quickForward',
    'message.quickReply',
    'message.quickReplyAll',
    'message.restore',
    'move.hint',
    'move.noTargets',
    'move.pick',
    'move.title',
    'preview.close',
    'preview.download',
    'preview.loading',
    'preview.officeHint',
    'preview.open',
    'preview.pdfHint',
    'preview.retry',
    'preview.tooLarge',
    'preview.truncated',
    'protocol.ews',
    'protocol.imap',
    'reader.archiveAll',
    'reader.archiveDone',
    'reader.archiveFailed',
    'reader.archiveFallback',
    'reader.archiveInvalid',
    'reader.archiveNetwork',
    'reader.archiveRetry',
    'reader.archiving',
    'reader.attachmentFallback',
    'reader.fileArchive',
    'reader.fileExcel',
    'reader.fileGeneric',
    'reader.fileImage',
    'reader.fileMedia',
    'reader.filePdf',
    'reader.filePpt',
    'reader.fileText',
    'reader.fileWord',
    'reader.loadRemoteImages',
    'reader.me',
    'reader.more',
    'reader.recipientBcc',
    'reader.recipientCc',
    'reader.recipientMore',
    'reader.recipientPeople',
    'reader.recipientTo',
    'reader.recipientsHide',
    'reader.recipientsShow',
    'reader.remoteImagesBlocked',
    'reader.replyAll',
    'reader.restore',
    'reader.unknownRecipient',
    'reader.unknownType',
    'receive.all',
    'receive.allDone',
    'receive.busy',
    'receive.button',
    'receive.current',
    'receive.currentDone',
    'receive.currentTitle',
    'receive.failed',
    'receive.menu',
    'receive.none',
    'receive.partial',
    'scheduled.cancel',
    'scheduled.cancelBody',
    'scheduled.cancelBodyUnsent',
    'scheduled.cancelFailed',
    'scheduled.cancelTitle',
    'scheduled.cancelled',
    'scheduled.cancelling',
    'scheduled.emptyHint',
    'scheduled.emptyTitle',
    'scheduled.errorHint',
    'scheduled.errorLabel',
    'scheduled.errorTitle',
    'scheduled.hint.failed',
    'scheduled.hint.needs_confirm',
    'scheduled.hint.sending',
    'scheduled.hint.uncertain',
    'scheduled.invalidTime',
    'scheduled.loading',
    'scheduled.nav',
    'scheduled.refresh',
    'scheduled.reschedule',
    'scheduled.rescheduleBody',
    'scheduled.rescheduleConfirm',
    'scheduled.rescheduleFailed',
    'scheduled.rescheduleNotAllowed',
    'scheduled.rescheduleTitle',
    'scheduled.rescheduled',
    'scheduled.rescheduling',
    'scheduled.sendAt',
    'scheduled.status.failed',
    'scheduled.status.needs_confirm',
    'scheduled.status.scheduled',
    'scheduled.status.sending',
    'scheduled.status.uncertain',
    'scheduled.status.unknown',
    'scheduled.title',
    'scheduled.tooFar',
    'scheduled.tooSoon',
    'scheduled.total',
    'settings.accountAdd',
    'settings.accountButton',
    'settings.accountConnected',
    'settings.accountCurrent',
    'settings.accountEdit',
    'settings.accountEmpty',
    'settings.accountHint',
    'settings.accountNote',
    'settings.accountSection',
    'settings.accountSummary',
    'settings.accountTitle',
    'settings.autoCollect',
    'settings.autoCollectHint',
    'settings.conflict',
    'settings.conflictReload',
    'settings.currentMailbox',
    'settings.loadFailed',
    'settings.loading',
    'settings.navLabel',
    'settings.otherHint',
    'settings.saveFailed',
    'settings.saved',
    'settings.saving',
    'settings.signatureAccountLabel',
    'settings.signatureAlignCenter',
    'settings.signatureAlignLeft',
    'settings.signatureAlignRight',
    'settings.signatureAllSaved',
    'settings.signatureBulletList',
    'settings.signatureColorAmber',
    'settings.signatureColorBlue',
    'settings.signatureColorCharcoal',
    'settings.signatureColorChoice',
    'settings.signatureColorCustom',
    'settings.signatureColorGray',
    'settings.signatureColorGreen',
    'settings.signatureColorMagenta',
    'settings.signatureColorOrange',
    'settings.signatureColorPurple',
    'settings.signatureColorRed',
    'settings.signatureColorTeal',
    'settings.signatureCreate',
    'settings.signatureDefaultNewMail',
    'settings.signatureDefaultNone',
    'settings.signatureDefaultReply',
    'settings.signatureDefaultTag',
    'settings.signatureDefaultsHint',
    'settings.signatureDefaultsNote',
    'settings.signatureDefaultsTitle',
    'settings.signatureDelete',
    'settings.signatureDeleteBody',
    'settings.signatureDeleteConfirm',
    'settings.signatureDeleteTitle',
    'settings.signatureDiscard',
    'settings.signatureDiscardBody',
    'settings.signatureDiscardTitle',
    'settings.signatureEditHint',
    'settings.signatureEditor',
    'settings.signatureEmptyHint',
    'settings.signatureEmptyTitle',
    'settings.signatureFailed',
    'settings.signatureFont',
    'settings.signatureFontDeng',
    'settings.signatureFontSong',
    'settings.signatureFontYahei',
    'settings.signatureHint',
    'settings.signatureLabel',
    'settings.signatureLink',
    'settings.signatureListTitle',
    'settings.signatureLoadFailed',
    'settings.signatureLoading',
    'settings.signatureNameDuplicate',
    'settings.signatureNamePlaceholder',
    'settings.signatureNameRequired',
    'settings.signatureNameTooLong',
    'settings.signatureNew',
    'settings.signatureNewBody',
    'settings.signatureNewName',
    'settings.signatureNewTitle',
    'settings.signatureNoDefault',
    'settings.signatureNoSignatures',
    'settings.signatureNumberedList',
    'settings.signaturePlaceholder',
    'settings.signatureRename',
    'settings.signatureRenameBody',
    'settings.signatureRenameTitle',
    'settings.signatureRestore',
    'settings.signatureSave',
    'settings.signatureSaveAll',
    'settings.signatureSaveFailed',
    'settings.signatureSaved',
    'settings.signatureSize',
    'settings.signatureSourceEditor',
    'settings.signatureTextColor',
    'settings.signatureTitle',
    'settings.signatureTooLong',
    'settings.signatureToolbar',
    'settings.signatureUnsaved',
    'settings.tabAccount',
    'settings.tabListLabel',
    'settings.tabOther',
    'settings.tabSignature',
    'settings.title',
    'settings.unreadPollHint',
    'settings.unreadPollInvalid',
    'settings.unreadPollLabel',
    'settings.unreadPollSave',
    'setup.domainPlaceholder',
    'setup.emailPlaceholder',
    'setup.endpointPlaceholder',
    'setup.imapHostPlaceholder',
    'setup.oauthRemoved',
    'setup.oauthUnavailable.gmail',
    'setup.oauthUnavailable.outlook',
    'setup.pop3Host',
    'setup.pop3HostPlaceholder',
    'setup.protocolImap',
    'setup.protocolPop3',
    'setup.receiveProtocol',
    'setup.smtpHostPlaceholder',
    'setup.usernamePlaceholder',
    'sidebar.label',
    'starred.added',
    'starred.emptyHint',
    'starred.emptyTitle',
    'starred.failed',
    'starred.nav',
    'starred.removed',
    'starred.star',
    'starred.unstar',
    'toast.deleteFailedCount',
    'toast.deletedHardMany',
    'toast.emptyTrashDone',
    'toast.emptyTrashFailed',
    'toast.markFailed',
    'toast.markedRead',
    'toast.markedReadMany',
    'toast.markedUnread',
    'toast.moveFailed',
    'toast.moved',
    'toast.restoreFailed',
    'toast.restored',
    'toast.spamDone',
    'toast.spamFailed',
    'toast.undoDone',
    'toast.undoFailed',
    'topbar.backToMail',
    'topbar.contacts',
    'topbar.searchHintAfter',
    'topbar.searchHintBefore',
    'trigger.mailGroup',
    'trigger.noSubject',
  ]);
});

test('setup validation and provider helpers follow the legacy rules', () => {
  const { plugin } = loadPlugin('en');
  const T = plugin.__test;
  const en = T.dictionaries.en;
  const providers = [
    { id: 'gmail', label: 'Gmail', kind: 'imap', domains: ['gmail.com', 'googlemail.com'], imap: { host: 'imap.gmail.com', port: 993 }, smtp: { host: 'smtp.gmail.com', port: 465 } },
    { id: 'qq', label: 'QQ 邮箱', kind: 'imap', domains: ['qq.com', 'foxmail.com'], imap: { host: 'imap.qq.com', port: 993 }, smtp: { host: 'smtp.qq.com', port: 465 } },
    { id: 'custom', label: 'Custom', kind: 'imap', domains: [], imap: null, smtp: null },
    { id: 'exchange', label: 'Exchange (EWS)', kind: 'ews', domains: [], imap: null, smtp: null },
  ];
  const base = {
    email: 'user@example.com',
    provider: 'custom',
    password: 'secret',
    endpoint: '',
    domain: '',
    username: '',
    imapHost: 'imap.example.com',
    imapPort: 993,
    smtpHost: 'smtp.example.com',
    smtpPort: 465,
    insecureTls: false,
  };

  assert.equal(T.validateSetupPayload(base, { providers }), '');
  assert.equal(T.validateSetupPayload({ ...base, email: '' }, { providers }), en['setup.needFieldsSave']);
  assert.equal(T.validateSetupPayload({ ...base, email: 'bad' }, { providers }), en['setup.invalidEmail']);
  assert.equal(T.validateSetupPayload({ ...base, password: '' }, { providers }), en['setup.needPassword']);
  assert.equal(T.validateSetupPayload({ ...base, password: '' }, { providers, canKeepPassword: true }), '');
  assert.equal(T.validateSetupPayload({ ...base, imapHost: '' }, { providers }), en['setup.needServer']);
  assert.equal(T.validateSetupPayload({ ...base, smtpHost: '' }, { providers }), en['setup.needServer']);
  assert.equal(T.validateSetupPayload({ ...base, imapPort: 70000 }, { providers }), en['setup.invalidPort']);
  assert.equal(T.validateSetupPayload({ ...base, smtpPort: Number.NaN }, { providers }), en['setup.invalidPort']);

  const exchange = { ...base, provider: 'exchange', endpoint: 'http://mail.example.com/EWS/Exchange.asmx', domain: 'EXAMPLE', username: 'user' };
  assert.equal(T.validateSetupPayload(exchange, { providers }), en['setup.needHttps']);
  assert.equal(T.validateSetupPayload({ ...exchange, endpoint: 'https://mail.example.com/EWS/Exchange.asmx', domain: '' }, { providers }), en['setup.needExchangeFields']);
  assert.equal(T.validateSetupPayload({ ...exchange, endpoint: 'https://mail.example.com/EWS/Exchange.asmx', username: '' }, { providers }), en['setup.needExchangeFields']);
  assert.equal(T.validateSetupPayload({ ...exchange, endpoint: 'https://mail.example.com/EWS/Exchange.asmx' }, { providers }), '');

  assert.equal(T.providerForEmail(providers, 'a@gmail.com'), 'gmail');
  assert.equal(T.providerForEmail(providers, 'A@QQ.COM'), 'qq');
  assert.equal(T.providerForEmail(providers, 'a@example.com'), 'custom');
  assert.equal(T.providerForEmail(providers, 'not-an-email'), '');
  assert.equal(T.providerLabel(providers, 'qq'), 'QQ 邮箱');
  assert.equal(T.providerLabel(providers, 'missing'), 'missing');
  assert.equal(T.providerHint(providers, 'gmail'), en['setup.hint.gmail']);
  assert.equal(T.providerHint(providers, 'unknown'), '');

  const qq = T.applyProviderFields(base, T.findProvider(providers, 'qq'));
  assert.equal(qq.imapHost, 'imap.qq.com');
  assert.equal(qq.imapPort, '993');
  assert.equal(qq.smtpHost, 'smtp.qq.com');
  assert.equal(qq.smtpPort, '465');
  const custom = T.applyProviderFields(qq, T.findProvider(providers, 'custom'));
  assert.equal(custom.imapHost, '');
  assert.equal(custom.imapPort, '993');
  assert.equal(custom.smtpHost, '');
  assert.equal(custom.smtpPort, '465');
});

test('formatting, address parsing and text helpers are pure and localized', () => {
  const { plugin } = loadPlugin('en');
  const T = plugin.__test;

  assert.equal(T.formatSize(0), '0 B');
  assert.equal(T.formatSize(512), '512 B');
  assert.equal(T.formatSize(1024), '1 KB');
  assert.equal(T.formatSize(12288), '12 KB');
  assert.equal(T.formatSize(1572864), '1.5 MB');

  assert.equal(T.initial('alice'), 'A');
  assert.equal(T.initial('张三'), '张');
  assert.equal(T.initial(''), '?');
  assert.equal(T.initial('  bob', 'x@y.z'), 'B');

  const palette = ['b', 'g', 'a', 'r', ''];
  assert.ok(palette.includes(T.avatarClass('')));
  assert.equal(T.avatarClass('zhang.wei@example.com'), T.avatarClass('zhang.wei@example.com'));

  assert.equal(T.escapeText('<a href="x">&'), '&lt;a href="x"&gt;&amp;');
  assert.equal(T.plainToHtml('a\nb\n\nc<d'), '<p>a<br>b</p><p>c&lt;d</p>');
  assert.deepEqual(
    Array.from(T.parseAddresses('a@example.com, b@example.com; bad 王五 c@example.com\nd@example.com')),
    ['a@example.com', 'b@example.com', 'c@example.com', 'd@example.com'],
  );
  assert.equal(T.htmlToTextFallback('<p>Hello</p><p>World<br>!</p>'), 'Hello\nWorld\n!');

  assert.equal(T.formatTime(''), '');
  assert.equal(T.formatTime('not a date'), '');
  assert.equal(T.formatDateTime(''), '');
  assert.equal(T.formatDateTime('not a date'), 'not a date');

  assert.equal(T.t('badge.unread', { count: 3 }), '3 unread');
  const zh = loadPlugin('zh');
  assert.equal(zh.plugin.__test.t('badge.unread', { count: 3 }), '未读 3 封');
});

test('the HTML body is sanitized before the only dangerouslySetInnerHTML use', () => {
  const source = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8');
  const occurrences = source.match(/dangerouslySetInnerHTML/g) || [];
  assert.equal(occurrences.length, 1);
  assert.match(source, /dangerouslySetInnerHTML:\s*\{\s*__html:\s*sanitizeHtml\(message\.body\)\s*\}/);
  assert.doesNotMatch(source, /innerHTML\s*=\s*message\.body/);
  assert.doesNotMatch(source, /innerHTML\s*=\s*(?:response|payload)\./);

  // Ported sanitizer rules from public/mail.js.
  assert.match(source, /function sanitizeHtml\(html\)/);
  assert.match(source, /DROP_TAGS = 'script,style,link,meta,title,base,iframe,object,embed,form,input,button,textarea,select,video,audio,noscript,svg,math,canvas,template'/);
  assert.match(source, /name\.startsWith\('on'\)/);
  assert.match(source, /name === 'srcset'/);
  assert.match(source, /name === 'class'/);
  assert.match(source, /name === 'id'/);
  assert.match(source, /name === 'style'/);
  assert.match(source, /\/\^\\s\*cid:\/i\.test\(value\)/);
  assert.match(source, /name === 'src'\) node\.setAttribute\('loading', 'lazy'\)/);
  assert.match(source, /\/\^\\s\*\(javascript\|data\):\/i\.test\(value\)/);
  assert.match(source, /setAttribute\('target', '_blank'\)/);
  assert.match(source, /setAttribute\('rel', 'noopener noreferrer'\)/);
  assert.match(source, /function sanitizeOutgoingHtml\(html\)/);
  assert.match(source, /function degradeBrokenImages\(/);
  assert.match(source, /reader\.imageUnavailable/);
  assert.match(source, /template\.innerHTML = cleaned/);
});

test('the React client has no native dialogs, selects, or frame/theme bridges', () => {
  const source = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /window\.(?:alert|confirm|prompt)\b/);
  assert.doesNotMatch(source, /\b(?:alert|confirm|prompt)\s*\(/);
  assert.doesNotMatch(source, /<select\b/i);
  assert.doesNotMatch(source, /\bh\(\s*['"]select['"]/);
  assert.doesNotMatch(source, /createElement\(\s*['"]select['"]/);
  assert.doesNotMatch(source, /postMessage/);
  assert.doesNotMatch(source, /shell\.bottom/);
  assert.doesNotMatch(source, /createElement\(\s*['"]iframe['"]/);
  assert.doesNotMatch(source, /\bh\(\s*['"]iframe['"]/);
  assert.doesNotMatch(source, /position:\s*['"]fixed['"]/);
  assert.doesNotMatch(source, /window\.parent/);
  assert.match(source, /label: \(\) => t\('sidebar\.label'\)/);
  assert.match(source, /ctx\.slots\.register\(\{\s*name: 'main',\s*key: PANEL_ID/);
  assert.match(source, /\/dsh-flash-mail\/panel\/mail-react\.css/);
});

function collectCssSelectors(css) {
  const selectors = [];
  const keyframes = [];
  const scan = (input) => {
    let index = 0;
    while (index < input.length) {
      const ch = input[index];
      if (/\s/.test(ch)) {
        index += 1;
        continue;
      }
      if (input.startsWith('/*', index)) {
        index = input.indexOf('*/', index + 2) + 2;
        continue;
      }
      if (ch === '@') {
        const brace = input.indexOf('{', index);
        const prelude = input.slice(index, brace).trim();
        let depth = 0;
        let end = brace;
        for (; end < input.length; end += 1) {
          if (input[end] === '{') depth += 1;
          else if (input[end] === '}') {
            depth -= 1;
            if (depth === 0) break;
          }
        }
        const body = input.slice(brace + 1, end);
        if (prelude.startsWith('@keyframes')) keyframes.push(prelude);
        else if (prelude.startsWith('@media') || prelude.startsWith('@supports')) scan(body);
        index = end + 1;
        continue;
      }
      const brace = input.indexOf('{', index);
      const close = input.indexOf('}', brace);
      selectors.push(input.slice(index, brace).trim());
      index = close + 1;
    }
  };
  scan(css);
  return { selectors, keyframes };
}

function splitSelectorList(selectorList) {
  const parts = [];
  let depth = 0;
  let current = '';
  for (const ch of selectorList) {
    if (ch === '(' || ch === '[') depth += 1;
    else if (ch === ')' || ch === ']') depth -= 1;
    if (ch === ',' && depth === 0) {
      parts.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  parts.push(current.trim());
  return parts.filter(Boolean);
}

test('public/mail-react.css is fully scoped and uses Host semantic tokens and typography', () => {
  const css = readFileSync(new URL('../public/mail-react.css', import.meta.url), 'utf8');
  assert.match(css, /^\/\* SPDX-License-Identifier: AGPL-3\.0-only \*\//m);
  assert.match(css, /^\/\* Copyright \(C\) 2026 Martin \*\//m);
  assert.equal(css.includes('position:fixed'), false);
  assert.equal(css.includes(':root'), false);
  assert.equal(css.includes('[data-theme="dark"]'), false);
  assert.doesNotMatch(css, /--(?:bg|surface|subtle|hover|ink|secondary|muted|line|blue|blue-soft|blue-line|green|green-soft|amber|amber-soft|red|red-soft|shadow|scrim|sel|primary-ink):/);
  assert.match(css, /\.dsh-flash-mail-root\{[^}]*font-family:var\(--dsw-font-family\)/);
  assert.match(css, /font-family:var\(--dsw-font-mono\)/);
  assert.match(css, /var\(--dsw-alias-bg-base\)/);
  assert.match(css, /var\(--dsw-alias-label-primary\)/);
  assert.match(css, /var\(--dsw-alias-state-business-primary\)/);
  assert.match(css, /var\(--dsw-alias-state-success-primary\)/);
  assert.match(css, /var\(--dsw-alias-state-error-primary\)/);
  assert.match(css, /color-mix\(in srgb, var\(--dsw-alias-/);
  assert.match(css, /\.dsh-flash-mail-root \.readerbody\{[^}]*font-size:14px/);
  assert.match(css, /\.dsh-flash-mail-root \.btn\{[^}]*font-size:13px/);
  assert.match(css, /\.dsh-flash-mail-root \.input\{[^}]*font-size:13px/);
  assert.match(css, /\.dsh-flash-mail-root \.navitem\{[^}]*font-size:13px/);
  assert.equal(css.includes('.brand h1'), false, 'topbar brand title is intentionally removed');
  assert.doesNotMatch(css, /font-size:(?:9|10|15|17|18)px/);
  assert.doesNotMatch(css, /#[0-9a-fA-F]{3,8}\b/);
  assert.equal(/PingFang|Microsoft YaHei|ui-monospace|SFMono/.test(css), false);
  assert.match(css, /\.dsh-flash-mail-root \.mailbody/);
  assert.match(css, /\.dsh-flash-mail-root \.setupview\{position:absolute/);
  assert.match(css, /\.dsh-flash-mail-root \.scrim\{position:absolute/);
  assert.match(css, /\.dsh-flash-mail-root \.toast\{position:absolute/);

  const { selectors, keyframes } = collectCssSelectors(css);
  assert.ok(selectors.length > 80);
  for (const selectorList of selectors) {
    for (const selector of splitSelectorList(selectorList)) {
      assert.ok(
        selector.startsWith('.dsh-flash-mail-root'),
        `unscoped CSS selector: ${selector}`,
      );
    }
  }
  assert.ok(keyframes.length >= 5);
  for (const keyframe of keyframes) assert.match(keyframe, /^@keyframes dsh-flash-mail-/);
  for (const match of css.matchAll(/animation:([a-z0-9-]+)/g)) {
    if (match[1] === 'none') continue;
    assert.match(match[1], /^dsh-flash-mail-/);
  }
});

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

test('new contacts and settings copy is present and interpolated in both languages', () => {
  const en = loadPlugin('en').plugin.__test;
  const zh = loadPlugin('zh').plugin.__test;
  assert.equal(en.t('contacts.title'), 'Contacts');
  assert.equal(zh.t('contacts.title'), '通讯录');
  assert.equal(en.t('contacts.total', { count: 2 }), '2 contacts');
  assert.equal(zh.t('contacts.total', { count: 2 }), '共 2 位联系人');
  assert.equal(zh.t('settings.autoCollect'), '自动将往来联系人加入通讯录');
  assert.equal(en.t('settings.autoCollect'), 'Automatically add correspondents to contacts');
  assert.equal(en.t('contacts.saved', { contact: 'Alice <alice@example.com>' }), 'Contact saved: Alice <alice@example.com>');
  assert.equal(zh.t('contacts.deleteBody', { contact: 'Alice' }), '要从通讯录中删除「Alice」吗？');
  assert.ok(en.dictionaries.en['error.CONTACT_EXISTS']);
  assert.ok(zh.dictionaries.zh['error.CONTACT_NOT_FOUND']);
});

test('recipient token completion and suggestion menu helpers are consistent', () => {
  const { plugin } = loadPlugin('en');
  const T = plugin.__test;

  let info = T.composerTokenAt('alice@example.com, bo', 21);
  assert.equal(info.token, 'bo');
  assert.equal(info.start, 19);
  assert.equal(info.end, 21);
  info = T.composerTokenAt('alice@example.com', 5);
  assert.equal(info.token, 'alice');
  assert.equal(info.start, 0);
  info = T.composerTokenAt('a, b; ', 6);
  assert.equal(info.token, '');
  info = T.composerTokenAt('x\n bob@example.com', 100);
  assert.equal(info.token, 'bob@example.com');

  let completed = T.completeAddressToken('alice', 5, 'alice@example.com');
  assert.equal(completed.value, 'alice@example.com, ');
  assert.equal(completed.caret, 19);
  completed = T.completeAddressToken('bob@example.com, ch', 19, 'charlie@example.com');
  assert.equal(completed.value, 'bob@example.com, charlie@example.com, ');
  assert.equal(completed.caret, 38);
  completed = T.completeAddressToken('foo, bar', 3, 'foo@example.com');
  assert.equal(completed.value, 'foo@example.com, bar');
  assert.equal(completed.caret, 15);
  completed = T.completeAddressToken('   al', 5, 'alice@example.com');
  assert.equal(completed.value, '   alice@example.com, ');
  assert.equal(completed.caret, 22);

  assert.equal(T.suggestMenuOpen({ field: 'to', token: 'a', loading: true, searched: false, items: [] }, 'to'), true);
  assert.equal(T.suggestMenuOpen({ field: 'to', token: 'a', loading: false, searched: true, items: [] }, 'to'), true);
  assert.equal(T.suggestMenuOpen({ field: 'cc', token: 'a', loading: false, searched: true, items: [] }, 'to'), false);
  assert.equal(T.suggestMenuOpen({ field: 'to', token: '', loading: false, searched: false, items: [] }, 'to'), false);

  assert.equal(T.contactEmailValid('alice@example.com'), true);
  assert.equal(T.contactEmailValid('  alice@example.com  '), true);
  assert.equal(T.contactEmailValid('not-an-email'), false);
  assert.equal(T.contactEmailValid(''), false);
  assert.equal(T.contactLabel({ name: 'Alice', email: 'alice@example.com' }), 'Alice <alice@example.com>');
  assert.equal(T.contactLabel({ name: '', email: 'alice@example.com' }), 'alice@example.com');
});

test('contacts and settings actions call their endpoints and keep contacts when auto-collect is off', async () => {
  const calls = [];
  let serverAutoCollect = true;
  const fetch = async (url, options = {}) => {
    const href = String(url);
    const method = options.method || 'GET';
    const body = options.body ? JSON.parse(options.body) : null;
    calls.push({ href, method, body });
    if (href.includes('/api/contacts?')) {
      const parsed = new URL(href);
      const offset = Number(parsed.searchParams.get('offset') || 0);
      const page = offset > 0
        ? [{ id: 'c2', email: 'bob@example.com', name: 'Bob', source: 'manual', uses: 1, lastSeenAt: '2026-01-02T00:00:00.000Z' }]
        : [{
            id: 'c1',
            email: 'alice@example.com',
            name: 'Alice',
            source: 'manual',
            uses: 2,
            lastSeenAt: '2026-01-01T00:00:00.000Z',
          }];
      return {
        ok: true,
        json: async () => ({
          ok: true,
          contacts: page,
          total: 2,
          offset,
          hasMore: offset + page.length < 2,
        }),
      };
    }
    if (href.includes('/api/contacts/save')) {
      return { ok: true, json: async () => ({ ok: true, contact: { id: 'c2', email: 'bob@example.com', name: 'Bob', source: 'manual', uses: 0 } }) };
    }
    if (href.includes('/api/contacts/remove')) {
      return { ok: true, json: async () => ({ ok: true, removed: true }) };
    }
    if (href.includes('/api/settings')) {
      if (method === 'POST') {
        serverAutoCollect = Boolean(body.autoCollectContacts);
        return { ok: true, json: async () => ({ ok: true, autoCollectContacts: serverAutoCollect }) };
      }
      return { ok: true, json: async () => ({ ok: true, autoCollectContacts: serverAutoCollect }) };
    }
    throw new Error(`unexpected request ${href}`);
  };

  const { plugin } = loadPlugin('en', { fetch });
  const { actions, ui } = plugin.__test;

  await actions.loadContacts('ali');
  let state = ui.getSnapshot();
  assert.equal(state.contacts.loading, false);
  assert.equal(state.contacts.loaded, true);
  assert.equal(state.contacts.total, 2);
  assert.equal(state.contacts.items[0].email, 'alice@example.com');
  const listCall = calls.find((call) => call.href.includes('/api/contacts?'));
  assert.ok(listCall);
  assert.ok(listCall.href.includes('q=ali'));
  assert.ok(listCall.href.includes('limit=100'));
  assert.ok(listCall.href.includes('offset=0'));
  assert.equal(actions.loadMoreContacts(), true);
  await new Promise((resolve) => setTimeout(resolve, 20));
  state = ui.getSnapshot();
  assert.equal(state.contacts.items.length, 2);
  assert.equal(state.contacts.items[1].email, 'bob@example.com');
  assert.equal(state.contacts.loadingMore, false);
  const pageCalls = calls.filter((call) => call.href.includes('/api/contacts?'));
  assert.ok(pageCalls.at(-1).href.includes('offset=1'));
  assert.equal(actions.loadMoreContacts(), false, 'no further page is requested after all rows are loaded');

  await actions.loadSettings();
  assert.equal(ui.getSnapshot().settings.autoCollectContacts, true);
  assert.ok(calls.some((call) => call.href.endsWith('/api/settings') && call.method === 'GET'));

  const contactsBefore = ui.getSnapshot().contacts.items.slice();
  await actions.toggleAutoCollect(false);
  state = ui.getSnapshot();
  assert.equal(state.settings.autoCollectContacts, false);
  assert.equal(state.settings.saving, false);
  assert.equal(state.settings.saved, true);
  assert.equal(state.settings.saveError, null);
  const postCall = calls.filter((call) => call.href.endsWith('/api/settings') && call.method === 'POST').at(-1);
  assert.deepEqual(postCall.body, { autoCollectContacts: false });
  assert.equal(state.contacts.items.length, contactsBefore.length);
  assert.equal(state.contacts.items[0].email, contactsBefore[0].email);

  await actions.loadSettings();
  assert.equal(ui.getSnapshot().settings.autoCollectContacts, false);
});

test('the contact editor state validates email locally before saving', async () => {
  const { plugin } = loadPlugin('en');
  const { actions, ui } = plugin.__test;

  actions.openContactEditor(null);
  let editor = ui.getSnapshot().contacts.editor;
  assert.equal(editor.open, true);
  assert.equal(editor.mode, 'add');
  actions.updateContactEditorField('name', 'Alice');
  actions.updateContactEditorField('email', 'alice@example.com');
  editor = ui.getSnapshot().contacts.editor;
  assert.equal(editor.name, 'Alice');
  assert.equal(editor.email, 'alice@example.com');
  actions.closeContactEditor();
  assert.equal(ui.getSnapshot().contacts.editor.open, false);

  actions.openContactEditor({ id: 'c1', name: 'Bob', email: 'bob@example.com' });
  editor = ui.getSnapshot().contacts.editor;
  assert.equal(editor.mode, 'edit');
  assert.equal(editor.id, 'c1');
  assert.equal(editor.email, 'bob@example.com');
  assert.equal(editor.name, 'Bob');
  actions.updateContactEditorField('email', 'not-an-email');
  await actions.saveContactEditor();
  editor = ui.getSnapshot().contacts.editor;
  assert.equal(editor.open, true);
  assert.equal(editor.error, plugin.__test.dictionaries.en['contacts.emailInvalid']);
});

test('contacts, editor, settings and autocomplete markup expose accessible controls', () => {
  const { plugin } = loadPlugin('en');
  const T = plugin.__test;
  const dict = T.dictionaries.en;
  const base = T.getState();
  const contact = {
    id: 'c1',
    email: 'alice@example.com',
    name: 'Alice',
    source: 'manual',
    uses: 2,
    lastSeenAt: '2026-01-01T00:00:00.000Z',
  };
  const state = {
    ...base,
    view: 'contacts',
    account: { configured: true, email: 'user@example.com', providerLabel: 'Gmail' },
    contacts: {
      loaded: true,
      loading: false,
      error: null,
      query: '',
      searchText: '',
      items: [contact],
      total: 1,
      editor: { open: true, mode: 'edit', id: 'c1', name: 'Alice', email: 'alice@example.com', error: '', saving: false },
    },
    settings: {
      open: true,
      loaded: true,
      loading: false,
      saving: false,
      saved: false,
      loadError: null,
      saveError: null,
      autoCollectContacts: false,
    },
  };

  const app = T.MailApp({ state });
  const workspace = app.children.find((child) => child && child.props?.className?.includes('workspace'));
  assert.ok(workspace);
  assert.match(workspace.props.className, /contacts-mode/);
  assert.ok(workspace.children.some((child) => child && child.type === T.ContactsView));

  const view = T.ContactsView({ state });
  const search = findTreeNode(view, (node) => node.type === 'input');
  assert.ok(search);
  assert.equal(search.props['aria-label'], dict['contacts.searchLabel']);
  assert.equal(search.props.placeholder, dict['contacts.searchPlaceholder']);
  const addButton = findTreeNode(view, (node) => node.type === 'button' && String(node.props?.className || '').includes('contacts-add'));
  assert.ok(addButton);
  assert.ok(JSON.stringify(view).includes(dict['contacts.add']));

  const row = T.ContactRow({ contact });
  assert.ok(findTreeNode(row, (node) => node.type === 'button' && node.props?.title === dict['contacts.edit']));
  assert.ok(findTreeNode(row, (node) => node.type === 'button' && node.props?.title === dict['contacts.deleteTitle']));
  assert.ok(findTreeNode(row, (node) => String(node.props?.className || '').includes('pill') && node.children.includes(dict['contacts.sourceManual'])));

  const editorTree = T.ContactEditor({ state });
  const editorForm = findTreeNode(editorTree, (node) => node.type === 'form');
  assert.ok(editorForm);
  assert.equal(editorForm.props.className, 'dialog contact-dialog');
  const editorInputs = [];
  walkTree(editorTree, (node) => {
    if (node.type === 'input') editorInputs.push(node);
  });
  assert.equal(editorInputs.length, 6);
  assert.equal(editorInputs[0].props.value, 'Alice');
  assert.equal(editorInputs[1].props.value, 'alice@example.com');
  for (const input of editorInputs.slice(2)) assert.equal(input.props.value, '');
  const saveButton = findTreeNode(editorTree, (node) => node.type === 'button' && node.props?.type === 'submit');
  assert.ok(saveButton);
  assert.deepEqual(saveButton.children, [dict['contacts.save']]);

  const otherTree = T.SettingsPanel({ state: { ...state, settings: { ...state.settings, tab: 'other' } } });
  const offSwitch = findTreeNode(otherTree, (node) => node.props?.role === 'switch');
  assert.ok(offSwitch);
  assert.equal(offSwitch.props['aria-checked'], 'false');
  assert.equal(offSwitch.props['aria-labelledby'], 'dsh-flash-mail-auto-collect-label');
  assert.equal(offSwitch.props.disabled, false);
  const accountTree = T.SettingsPanel({ state: { ...state, accounts: [{ id: 'a1', configured: true, email: 'user@example.com', providerLabel: 'Gmail' }], activeId: 'a1', settings: { ...state.settings, tab: 'account' } } });
  assert.ok(findTreeNode(accountTree, (node) => node.type === 'button' && JSON.stringify(node.children).includes(dict['settings.accountEdit'])));
  assert.ok(findTreeNode(accountTree, (node) => node.type === 'button' && JSON.stringify(node.children).includes(dict['settings.accountAdd'])));

  const onTree = T.SettingsPanel({ state: { ...state, settings: { ...state.settings, tab: 'other', autoCollectContacts: true } } });
  const onSwitch = findTreeNode(onTree, (node) => node.props?.role === 'switch');
  assert.equal(onSwitch.props['aria-checked'], 'true');
  assert.match(String(onSwitch.props.className), /\bon\b/);

  const suggestState = {
    ...state,
    composeOpen: true,
    composeSuggest: {
      field: 'to',
      token: 'ali',
      items: [{ id: 'c1', email: 'alice@example.com', name: 'Alice' }],
      loading: false,
      searched: true,
      activeIndex: 0,
      error: null,
    },
  };
  const recipientTree = T.RecipientField({
    field: 'to',
    label: dict['compose.to'],
    hint: dict['compose.toHint'],
    placeholder: dict['compose.toPlaceholder'],
    defaultValue: 'ali',
    state: suggestState,
    inputRef: () => {},
  });
  const combobox = findTreeNode(recipientTree, (node) => node.type === 'input');
  assert.ok(combobox);
  assert.equal(combobox.props.role, 'combobox');
  assert.equal(combobox.props['aria-autocomplete'], 'list');
  assert.equal(combobox.props['aria-expanded'], 'true');
  assert.equal(combobox.props['aria-controls'], 'dsh-flash-mail-suggest-to');
  assert.equal(combobox.props['aria-activedescendant'], 'dsh-flash-mail-suggest-to-0');
  const listbox = findTreeNode(recipientTree, (node) => node.props?.role === 'listbox');
  assert.ok(listbox);
  const option = findTreeNode(recipientTree, (node) => node.props?.role === 'option');
  assert.ok(option);
  assert.equal(option.props.id, 'dsh-flash-mail-suggest-to-0');
  assert.equal(option.props['aria-selected'], 'true');

  const emptySuggest = {
    ...suggestState,
    composeSuggest: { field: 'to', token: 'zzz', items: [], loading: false, searched: true, activeIndex: -1, error: null },
  };
  const emptyTree = T.RecipientField({
    field: 'to',
    label: dict['compose.to'],
    hint: dict['compose.toHint'],
    placeholder: dict['compose.toPlaceholder'],
    defaultValue: 'zzz',
    state: emptySuggest,
    inputRef: () => {},
  });
  assert.equal(findTreeNode(emptyTree, (node) => node.props?.role === 'option'), null);
  assert.ok(findTreeNode(emptyTree, (node) => node.props?.className === 'suggest-note' && node.children.includes(dict['contacts.suggestEmpty'])));

  assert.equal(findTreeNode(otherTree, (node) => node.type === 'select'), null);
  assert.equal(findTreeNode(view, (node) => node.type === 'select'), null);
  assert.equal(findTreeNode(recipientTree, (node) => node.type === 'select'), null);
});

test('the contacts, settings and autocomplete UI is wired to the expected endpoints', () => {
  const source = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8');
  assert.ok(source.includes('api(`contacts?${params}`)'));
  assert.ok(source.includes("api('contacts/save', { method: 'POST'"));
  assert.ok(source.includes("api('contacts/remove', { method: 'POST'"));
  assert.ok(source.includes("api('settings')"));
  assert.ok(source.includes("api('settings', { method: 'POST'"));
  assert.match(source, /role: 'switch'/);
  assert.match(source, /'aria-checked'/);
  assert.match(source, /role: 'listbox'/);
  assert.match(source, /role: 'option'/);
  assert.match(source, /'aria-autocomplete': 'list'/);
  assert.match(source, /onMouseDown: \(event\) => event\.preventDefault\(\)/);
  for (const key of ['ArrowDown', 'ArrowUp', 'Enter', 'Escape']) {
    assert.ok(source.includes(`event.key === '${key}'`), key);
  }
  assert.doesNotMatch(source, /<select\b/i);
  assert.doesNotMatch(source, /h\(\s*['"]select['"]/);
});
