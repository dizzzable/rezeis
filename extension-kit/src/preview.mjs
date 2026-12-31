import { studioEvent, studioFacts, applyEvent } from './studio.ts';
import { simulate50 } from './fixture50.mjs';
import { isRead50 } from './platform-spec50.ts';
import { simulateGame35, debugGame40 } from './game35.mjs';
import { calculate } from './compute.mjs';
import { checkSettings, ContractError, inspect, slots } from './contract.mjs';

const labels = {
  quests: { ru: 'Открыть задания', en: 'View quests' },
  plans: { ru: 'Смотреть тарифы', en: 'View plans' },
  exchange: { ru: 'К обмену баллов', en: 'View exchange options' },
};

function renderBlock(block, locale) {
  const { type } = block;
  if (type === 'list') return { type, items: block.items.map(item => item[locale]) };
  const label = block.label[locale];
  if (type === 'metric') return { type, label, value: block.value[locale] };
  if (type === 'progress') return { type, label, percent: block.percent };
  return { type, label, body: block.body[locale] };
}

function compare(a, b) {
  const left = a.split('.').map(Number);
  const right = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    if (left[i] !== right[i]) return left[i] - right[i];
  }
  return 0;
}

// Count paths by the state they reach. Even a 12-step graph with four choices per
// step costs only a small table of (step, answered, score) states.
export function routeStats(flow, passPercent) {
  const states = Array.from({ length: flow.length + 1 }, () => new Map());
  const stride = flow.length + 1;
  states[0].set(0, 1);
  for (const [step, { choices }] of flow.entries()) {
    for (const [key, count] of states[step]) {
      for (const choice of choices) {
        const target = states[choice.next];
        const nextKey = key + stride + choice.score;
        target.set(nextKey, (target.get(nextKey) ?? 0) + count);
      }
    }
  }
  let paths = 0;
  let wins = 0;
  for (const [key, count] of states[flow.length]) {
    const score = key % stride;
    const total = Math.floor(key / stride);
    paths += count;
    if (100 * score >= passPercent * total) wins += count;
  }
  return { paths, wins };
}

function effective(pkg, settings = pkg.settings ?? pkg.ui.defaults) {
  checkSettings(settings);
  const overrides = settings.parameters ?? [];
  if (new Set(overrides.map(p => p.key)).size !== overrides.length ||
      overrides.some(p => !pkg.ui.compute?.parameters.some(f => f.key === p.key && p.value >= f.min && p.value <= f.max))) {
    throw new ContractError('SETTINGS', 'settings/parameters', 'Проверьте параметры расчёта', 'Check calculation parameters');
  }
  const fields = pkg.ui.fields;
  const values = settings.values;
  const option = fields?.scenario?.options.find(entry => entry.id === values?.scenario);
  if (!!pkg.ui.flow !== (settings.passPercent !== undefined) ||
      (values && (!fields || Object.keys(values).some(key => !Object.hasOwn(fields, key)))) ||
      (values?.scenario !== undefined && !option)) {
    throw new ContractError('SETTINGS', 'settings/values',
      'Проверьте поля и выбранный сценарий', 'Check the fields and selected route');
  }
  const ui = structuredClone(pkg.ui);
  if ((settings.auth && (!ui.auth || (settings.auth.collapse && settings.auth.layout !== 'providers-first'))) ||
      (settings.home && (!ui.home || !!settings.home.admin !== !!ui.home.admin || !!settings.home.cabinet !== !!ui.home.cabinet)) ||
      (settings.tabStyle && !ui.tab) ||
      (settings.audience && (!ui.slots.includes('cabinet.tabs') || (settings.audience.plan && settings.audience.subscription === 'inactive'))) ||
      (settings.placement && !ui.placement)) {
    throw new ContractError('SETTINGS', 'settings', 'Проверьте настройки экрана', 'Check layout settings');
  }
  if (settings.home) ui.home = settings.home;
  if (settings.tabStyle) Object.assign(ui.tab, settings.tabStyle);
  if (settings.auth) ui.auth = settings.auth;
  if (settings.placement) ui.placement = settings.placement;
  if (option) ui.flow = option.flow;
  if (values?.pageTitle) ui.page.title = values.pageTitle;
  if (values?.pageMessage) ui.page.message = values.pageMessage;
  if (values?.pageCode) ui.page.code = values.pageCode;
  if (values?.goal !== undefined) ui.pointsGoal.target = values.goal;
  return { ui, settings, title: values?.title ?? pkg.manifest.name };
}

// One in-memory installation, not a substitute for the panel's persistent authorization.
export class Preview {
  #current;
  #state = new Map();
  #previous;
  #enabled = false;
  #versions = new Map();

  #resetRooms() {
    // Rooms are isolated by installation generation, even on rollback.
    for (const save of this.#state.values()) {
      delete save.room;
      delete save.tournament;
    }
  }

  constructor(bytes) {
    this.#current = inspect(bytes, { includeModules: true });
    this.#versions.set(this.#current.manifest.version, this.#current.sha256);
  }

  #check(pkg, { grants = [], supported = [], panelVersion } = {}) {
    if (pkg.ui.hotfix && pkg.ui.hotfix.panelVersion !== panelVersion) {
      throw new ContractError('PANEL_VERSION', 'ui.json/hotfix/panelVersion',
        'Другая версия панели', 'Panel version mismatch');
    }
    const missing = pkg.ui.slots.find(slot => !Array.isArray(supported) || !supported.includes(slot));
    if (missing) throw new ContractError('UNSUPPORTED', missing, 'Нет поддержки слота', 'Unsupported slot');
    const denied = pkg.manifest.permissions.find(p => !Array.isArray(grants) || !grants.includes(p));
    if (denied) throw new ContractError('DENIED', denied, 'Право не выдано', 'Permission not granted');
    if (!Array.isArray(grants) || grants.length !== pkg.manifest.permissions.length) {
      throw new ContractError('DENIED', 'manifest.json/permissions',
        'Укажите точный набор прав расширения', 'Grant exactly the permissions requested by this extension');
    }
  }

  enable(policy) {
    this.#check(this.#current, policy);
    this.#enabled = true;
  }

  disable() {
    this.#enabled = false;
    this.#resetRooms();
  }

  configure(settings) {
    effective(this.#current, settings);
    if (this.#current.ui.hotfix || this.#enabled) {
      throw new ContractError('SETTINGS', 'settings', 'Проверьте настройки пакета', 'Check settings for this package');
    }
    this.#current.settings = structuredClone(settings);
  }

  // An enabled installation keeps its original grants. A caller's policy for
  // a new version cannot replace the operator's separate activation step.
  #checkTransition(candidate, policy) {
    this.#check(candidate, policy);
    const active = this.#current.manifest.permissions;
    const next = candidate.manifest.permissions;
    if (this.#enabled && (active.length !== next.length || next.some(p => !active.includes(p)))) {
      throw new ContractError('DISABLE', 'revision', 'Сначала отключите расширение', 'Disable the extension first');
    }
  }

  update(bytes, policy) {
    const candidate = inspect(bytes, { includeModules: true });
    const installed = this.#current;
    if (candidate.sha256 === installed.sha256) return;
    if (this.#enabled && (installed.ui.skin || candidate.ui.skin || installed.ui.studio || candidate.ui.studio || installed.ui.hotfix || installed.ui.compute || installed.ui.tab || installed.ui.home || candidate.ui.tab || candidate.ui.home)) {
      throw new ContractError('DISABLE', 'revision', 'Сначала отключите расширение', 'Disable the extension first');
    }
    if (!!candidate.ui.business !== !!installed.ui.business || !!candidate.ui.compute !== !!installed.ui.compute || candidate.ui.hotfix?.target !== installed.ui.hotfix?.target ||
        candidate.manifest.type !== installed.manifest.type || candidate.manifest.id !== installed.manifest.id ||
        candidate.manifest.publisher !== installed.manifest.publisher) {
      throw new ContractError('IDENTITY', 'manifest.json', 'Другой ID, автор, тип или цель', 'Different ID, publisher, type or target');
    }
    if (compare(candidate.manifest.version, installed.manifest.version) <= 0) {
      throw new ContractError('VERSION', 'manifest.json/version', 'Нужна более новая версия', 'Expected a newer version');
    }
    const digest = this.#versions.get(candidate.manifest.version);
    if (digest && digest !== candidate.sha256) {
      throw new ContractError('CONFLICT', 'manifest.json/version', 'Версия уже занята', 'Version already used');
    }
    this.#checkTransition(candidate, policy);
    candidate.settings = installed.settings;
    effective(candidate);
    this.#versions.set(candidate.manifest.version, candidate.sha256);
    this.#previous = installed;
    this.#current = candidate;
    this.#resetRooms();
  }

  rollback(policy) {
    if (!this.#previous) throw new ContractError('NO_HISTORY', 'revision', 'Нет прошлой версии', 'No previous revision');
    if (this.#enabled && this.#current.manifest.permissions.some(p =>
      p.startsWith('ui.cabinet.') || p.startsWith('fix.') || p === 'run.studio' || p === 'run.module.compute')) {
      throw new ContractError('DISABLE', 'revision', 'Сначала отключите расширение', 'Disable the extension first');
    }
    this.#checkTransition(this.#previous, policy);
    this.#previous.settings = this.#current.settings;
    effective(this.#previous);
    this.#current = this.#previous;
    this.#resetRooms();
    this.#previous = undefined;
  }

  debug(input, policy) {
    if (!this.#enabled || !this.#current.ui.business?.runtime) return null;
    this.#check(this.#current, policy);
    // Keep diagnostic runs stateless, even if a fixture fails mid-run.
    if (this.#current.ui.business.platform) return simulate50(this.#current.ui.business, this.#current.binaries, input, true);
    return debugGame40(this.#current.ui.business, this.#current.binaries, input);
  }

  simulate(input, policy) {
    if (!this.#enabled) return null;
    const { ui, settings } = effective(this.#current);
    if (ui.hotfix && policy?.panelVersion !== ui.hotfix.panelVersion) return null;
    this.#check(this.#current, policy);
    if (ui.business?.platform) return simulate50(ui.business, this.#current.binaries, input);
    if (ui.business) {
      const { schema, runtime } = ui.business;
      const key = schema + (!runtime ? 0 : runtime.rooms ? 1_000_000 : 2_000_000);
      const result = simulateGame35(ui.business, this.#current.binaries, input, this.#state.get(key));
      if (result) this.#state.set(key, {
        state: [...result.state], storage: [...result.storage], attempts: result.attempts,
        ...(runtime && { room: structuredClone(result.room), tournament: structuredClone(result.tournament), lastMoveAt: result.lastMoveAt, serverNow: result.serverNow }),
      });
      return result;
    }
    if (ui.compute) return calculate(ui.compute, input, settings.parameters, this.#current.binaries);
    if (ui.hotfix?.target === 'users.csv') {
      return { bom: ui.hotfix.bom, firstLine: 'username,email' };
    }
    if (ui.hotfix && typeof input === 'string') {
      for (const rule of ui.hotfix.rules) {
        const text = input.trim();
        if (!text.startsWith(rule.prefix)) continue;
        const rest = text.slice(rule.prefix.length);
        const value = rule.stripTrailingSlash ? rest.replace(/\/$/, '') : rest;
        if (/^[A-Za-z0-9_-]{1,128}$/.test(value)) return { field: rule.field, value };
      }
      return null;
    }
    if (ui.studio) {
      if (!['admin','cabinet'].includes(input?.side) || !Array.isArray(input.events) || input.events.length > 100) return null;
      const app = ui.studio[input.side];
      const facts = studioFacts.safeParse(input.facts ?? {});
      if (!app || !facts.success) return null;
      let state = { sequence: 0, values: app.initial };
      for (const raw of input.events) {
        const event = studioEvent.safeParse(raw);
        if (!event.success) return null;
        state = applyEvent(app, state, event.data, facts.data);
        if (!state) return null;
      }
      return state;
    }
    if (ui.tab?.questions && Array.isArray(input)) {
      const questions = ui.tab.questions;
      if (input.length > questions.length || input.some((answer, i) =>
        !Number.isInteger(answer) || !questions[i].choices[answer])) return null;
      const next = questions[input.length];
      if (next) return { done: false, label: next.label, choices: next.choices };
      return { done: true, scored: questions.filter(q => q.correct !== undefined).length,
        score: questions.filter((q, i) => q.correct === input[i]).length };
    }
    if (ui.flow && Array.isArray(input)) {
      let index = 0;
      let score = 0;
      for (const answer of input) {
        const choice = Number.isInteger(answer) && ui.flow[index]?.choices[answer];
        if (!choice) return null;
        score += choice.score;
        index = choice.next;
      }
      if (index === ui.flow.length) {
        return { done: true, score, total: input.length, passed: 100 * score >= settings.passPercent * input.length };
      }
      const step = ui.flow[index];
      return { done: false, text: step.text, choices: step.choices.map(choice => choice.label) };
    }
    return null;
  }

  cards(locale, policy) {
    if (!this.#enabled) return [];
    this.#check(this.#current, policy);
    const { ui, settings, title } = effective(this.#current);
    if (!['ru', 'en'].includes(locale)) throw new ContractError('LOCALE', 'locale', 'Нужен ru или en', 'Expected ru or en');
    const page = ui.page && {
      label: ui.page.label[locale], title: ui.page.title[locale], message: ui.page.message[locale],
      blocks: ui.page.blocks?.map(block => renderBlock(block, locale)),
      image: ui.page.image && { alt: ui.page.image.alt[locale], bytes: Buffer.byteLength(ui.page.image.png, 'base64') },
      code: ui.page.code,
    };
    const goal = ui.pointsGoal;
    return ui.slots.map(slot => ({
      ...(ui.home && { home: slot === 'admin.dashboard' ? { admin: ui.home.admin } : { cabinet: ui.home.cabinet } }),
      ...(ui.studio && { app: ui.studio[slot.split('.')[0]] }),
      ...(ui.tab && { tab: { icon: ui.tab.icon, order: ui.tab.order, destination: ui.tab.destination,
        questions: ui.tab.questions?.map(q => ({ label: q.label[locale], choices: q.choices.map(c => c[locale]) })) } }),
      ...(ui.auth && { auth: ui.auth, skin: ui.skin }),
      ...(ui.placement && { placement: ui.placement }),
      ...(ui.business && { business: {
        ...(ui.business.platform && { platform: {
          ...(ui.business.platform.fullstack && { fullstack:ui.business.platform.fullstack }),
          ui:ui.business.platform.ui, tables:ui.business.platform.storage.tables.map(t => t.name),
          routes:ui.business.platform.routes.map(r => ({
            name:r.name, trigger:r.trigger, scope:r.scope, readonly:isRead50(r),
            operations:r.operations.length, ...(r.webhook && { webhook:r.webhook }),
          })),
        } }),
        ...(ui.business.runtime && { runtime: runtimeSummary40(ui.business.runtime) }),
        ...(ui.business.studio && {
          scenes: ui.business.studio.scenes.map(s => ({ id:s.id, title:s.title[locale], seconds:s.seconds, shots:s.shots,
            gesture:s.gesture, goal:s.goal, objects:s.objects.length })),
          tournament: ui.business.studio.tournament,
        }),
        ...(ui.business.app ? { app:true } : {
          moves: ui.business.moves.map(m => ({ cost: m.cost, label: m.label[locale] })),
          rewards: ui.business.rewards.map(r => ({ ...r, label: r.label[locale] })),
          events: ui.business.events, leaderboard: ui.business.leaderboard,
          readUser: ui.business.readUser, readSubscription: ui.business.readSubscription,
          labels: ui.compute.outputs.slice(0, 3).map(o => o.label[locale]),
        }),
      } }),
      ...(ui.compute && !ui.business && { compute: {
        action: ui.compute.action[locale],
        inputs: ui.compute.inputs.map(f => ({ ...f, label: f.label[locale] })),
        outputs: ui.compute.outputs.map(o => ({ label: o.label[locale], labels: o.labels?.map(v => v[locale]) })),
      } }),
      ...(ui.flow && { passPercent: settings.passPercent, steps: ui.flow.map(step => ({
        text: step.text[locale], choices: step.choices.map(choice => ({ ...choice, label: choice.label[locale] })),
      })) }),
      ...(ui.actions && { actions: ui.actions.map(id => ({ id, label: labels[id][locale] })) }),
      ...(goal && { pointsGoal: {
        target: goal.target,
        examples: [
          { demoPoints: Math.floor(goal.target / 2), message: goal.below[locale] },
          { demoPoints: goal.target, message: goal.reached[locale] },
        ],
      } }),
      ...(page && { page }),
      slot, component: ui.component, title: title[locale],
      tone: settings.tone, message: settings.message[locale],
      ...(ui.blocks && { blocks: ui.blocks.map(block => renderBlock(block, locale)) }),
    }));
  }
}

// Source belongs in the isolated renderer only. Inspection and developer
// diagnostics show sizes and metadata without printing executable content.
export function runtimeSummary40({ html, css, js, ...runtime }) {
  return { ...runtime, bytes: {
    js: Buffer.byteLength(js), html: Buffer.byteLength(html), css: Buffer.byteLength(css),
  } };
}

export function preview(bytes) {
  const { manifest, ui } = inspect(bytes);
  const demo = new Preview(bytes);
  const policy = { supported: slots, grants: manifest.permissions, panelVersion: ui.hotfix?.panelVersion };
  demo.enable(policy);
  if (ui.hotfix) {
    if (ui.hotfix.target === 'users.csv') {
      return { target: ui.hotfix.target, panelVersion: policy.panelVersion,
        example: demo.simulate(null, policy), ...ui.defaults.message };
    }
    const examples = ui.hotfix.rules.map(rule => {
      const input = rule.prefix + 'Example' + (rule.stripTrailingSlash ? '/' : '');
      return { input, result: demo.simulate(input, policy) };
    });
    return { target: ui.hotfix.target, panelVersion: policy.panelVersion, examples, ...ui.defaults.message };
  }
  const routes = ui.flow && [
    { id: null, ...routeStats(ui.flow, ui.defaults.passPercent) },
    ...(ui.fields?.scenario?.options ?? []).map(({ id, flow }) => ({ id, ...routeStats(flow, ui.defaults.passPercent) })),
  ];
  return {
    ...(ui.compute && { parameters: ui.compute.parameters }),
    ...(ui.fields && { fields: ui.fields }), ...(routes && { routes }),
    ru: demo.cards('ru', policy), en: demo.cards('en', policy),
  };
}
