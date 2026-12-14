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

// One in-memory installation, not a substitute for the panel's persistent authorization.
export class Preview {
  #current;
  #previous;
  #enabled = false;
  #versions = new Map();

  constructor(bytes) {
    this.#current = inspect(bytes);
    this.#versions.set(this.#current.manifest.version, this.#current.sha256);
  }

  #check(pkg, { grants = [], supported = [], panelVersion } = {}) {
    if (pkg.ui.hotfix && pkg.ui.hotfix.panelVersion !== panelVersion) {
      throw new ContractError('PANEL_VERSION', 'ui.json/hotfix/panelVersion',
        'Другая версия панели', 'Panel version mismatch');
    }
    const missing = pkg.ui.slots.find(slot => !supported.includes(slot));
    if (missing) throw new ContractError('UNSUPPORTED', missing, 'Нет поддержки слота', 'Unsupported slot');
    const denied = pkg.manifest.permissions.find(p => !grants.includes(p));
    if (denied) throw new ContractError('DENIED', denied, 'Право не выдано', 'Permission not granted');
  }

  enable(policy) {
    this.#check(this.#current, policy);
    this.#enabled = true;
  }

  disable() {
    this.#enabled = false;
  }

  configure(settings) {
    checkSettings(settings);
    if (this.#current.ui.hotfix || !!this.#current.ui.flow !== (settings.passPercent !== undefined)) {
      throw new ContractError('SETTINGS', 'settings', 'Проверьте настройки пакета', 'Check settings for this package');
    }
    this.#current.settings = structuredClone(settings);
  }

  update(bytes, policy) {
    const candidate = inspect(bytes);
    const installed = this.#current;
    if (candidate.sha256 === installed.sha256) return;
    if (this.#enabled && installed.ui.hotfix) {
      throw new ContractError('DISABLE', 'revision', 'Сначала отключите исправление', 'Disable the fix first');
    }
    if (candidate.manifest.type !== installed.manifest.type || candidate.manifest.id !== installed.manifest.id ||
        candidate.manifest.publisher !== installed.manifest.publisher) {
      throw new ContractError('IDENTITY', 'manifest.json', 'Другой ID или автор', 'Different ID or publisher');
    }
    if (compare(candidate.manifest.version, installed.manifest.version) <= 0) {
      throw new ContractError('VERSION', 'manifest.json/version', 'Нужна более новая версия', 'Expected a newer version');
    }
    const digest = this.#versions.get(candidate.manifest.version);
    if (digest && digest !== candidate.sha256) {
      throw new ContractError('CONFLICT', 'manifest.json/version', 'Версия уже занята', 'Version already used');
    }
    this.#check(candidate, policy);
    this.#versions.set(candidate.manifest.version, candidate.sha256);
    candidate.settings = installed.settings;
    this.#previous = installed;
    this.#current = candidate;
  }

  rollback(policy) {
    if (!this.#previous) throw new ContractError('NO_HISTORY', 'revision', 'Нет прошлой версии', 'No previous revision');
    if (this.#enabled && this.#current.ui.hotfix) {
      throw new ContractError('DISABLE', 'revision', 'Сначала отключите исправление', 'Disable the fix first');
    }
    this.#check(this.#previous, policy);
    this.#current = this.#previous;
    this.#previous = undefined;
  }

  simulate(input, policy) {
    if (!this.#enabled) return null;
    const { ui, settings = ui.defaults } = this.#current;
    if (ui.hotfix && policy?.panelVersion !== ui.hotfix.panelVersion) return null;
    this.#check(this.#current, policy);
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
    const { ui, manifest, settings = ui.defaults } = this.#current;
    if (!['ru', 'en'].includes(locale)) throw new ContractError('LOCALE', 'locale', 'Нужен ru или en', 'Expected ru or en');
    const page = ui.page && {
      label: ui.page.label[locale], title: ui.page.title[locale], message: ui.page.message[locale],
      blocks: ui.page.blocks?.map(block => renderBlock(block, locale)),
      image: ui.page.image && { alt: ui.page.image.alt[locale], bytes: Buffer.byteLength(ui.page.image.png, 'base64') },
      code: ui.page.code,
    };
    const goal = ui.pointsGoal;
    return ui.slots.map(slot => ({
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
      slot, component: ui.component, title: manifest.name[locale],
      tone: settings.tone, message: settings.message[locale],
      ...(ui.blocks && { blocks: ui.blocks.map(block => renderBlock(block, locale)) }),
    }));
  }
}

export function preview(bytes) {
  const { manifest, ui } = inspect(bytes);
  const demo = new Preview(bytes);
  const policy = { supported: slots, grants: manifest.permissions, panelVersion: ui.hotfix?.panelVersion };
  demo.enable(policy);
  if (ui.hotfix) {
    const examples = ui.hotfix.rules.map(rule => {
      const input = rule.prefix + 'Example' + (rule.stripTrailingSlash ? '/' : '');
      return { input, result: demo.simulate(input, policy) };
    });
    return { target: ui.hotfix.target, panelVersion: policy.panelVersion, examples, ...ui.defaults.message };
  }
  return { ru: demo.cards('ru', policy), en: demo.cards('en', policy) };
}
