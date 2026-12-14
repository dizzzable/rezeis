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

  #check(pkg, { grants = [], supported = [] } = {}) {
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
    this.#current.settings = structuredClone(settings);
  }

  update(bytes, policy) {
    const candidate = inspect(bytes);
    const installed = this.#current;
    if (candidate.sha256 === installed.sha256) return;
    if (candidate.manifest.id !== installed.manifest.id ||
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
    this.#check(this.#previous, policy);
    this.#current = this.#previous;
    this.#previous = undefined;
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
  const { manifest } = inspect(bytes);
  const demo = new Preview(bytes);
  const policy = { supported: slots, grants: manifest.permissions };
  demo.enable(policy);
  return { ru: demo.cards('ru', policy), en: demo.cards('en', policy) };
}
