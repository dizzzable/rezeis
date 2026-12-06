import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  chunkKnowledgeDocument,
  KNOWLEDGE_CHUNK_MAX_CHARS,
  normaliseKnowledgeText,
  renderKnowledgeForPrompt,
  searchKnowledgeChunks,
  stemKnowledgeToken,
  tokeniseKnowledgeText,
  type KnowledgeDocument,
} from '../src/modules/ai-chat/services/knowledge-search';

/**
 * The knowledge search behind `POST ai-chat/search` and the AI chat's prompt.
 *
 * It replaced a stub that answered every query with «will be available after
 * the knowledge base is updated». What these tests pin is what an operator
 * relies on: a Russian or English question finds the section that answers it,
 * a question about nothing finds nothing (rather than the first page), and
 * the answer never outgrows the prompt budget.
 */

const TROUBLESHOOTING: KnowledgeDocument = {
  source: 'instruction',
  id: 'ins-troubleshooting',
  title: 'Решение проблем',
  content: [
    '# Решение проблем с подключением',
    '',
    '## Не удаётся подключиться',
    '',
    '### 1. Проверьте интернет-соединение',
    'Убедись, что у тебя есть доступ к интернету без VPN.',
    '',
    '### 2. Перезапусти приложение',
    'Полностью закрой приложение и открой снова.',
    '',
    '## Медленная скорость',
    'Переключись на ближайший сервер и проверь скорость без VPN.',
    '',
    '## Ошибка авторизации',
    'Проверь, что подписка активна, и обнови ссылку подписки в приложении.',
  ].join('\r\n'),
};

const HAPP: KnowledgeDocument = {
  source: 'instruction',
  id: 'ins-happ',
  title: 'Happ (iOS/Android)',
  content: [
    '# HAPP (Rezeis)',
    'HAPP is the recommended client.',
    '',
    '## Installation',
    'Install Happ from Google Play or the App Store, then import your subscription link.',
  ].join('\n'),
};

const FAQ_REFUND: KnowledgeDocument = {
  source: 'faq',
  id: 'faq-refund',
  title: 'Как вернуть деньги?',
  content: 'По вопросам возврата обращайся в поддержку — рассматриваем индивидуально.',
};

const FAQ_PAYMENT: KnowledgeDocument = {
  source: 'faq',
  id: 'faq-payment',
  title: 'Какие способы оплаты есть?',
  content: 'Карты, криптовалюта и Telegram Stars.',
};

const CORPUS: readonly KnowledgeDocument[] = [TROUBLESHOOTING, HAPP, FAQ_REFUND, FAQ_PAYMENT];

describe('knowledge text normalisation', () => {
  it('folds case, «ё» and punctuation, and drops Markdown', () => {
    assert.equal(normaliseKnowledgeText('**Не удаётся** подключиться!!! (iOS)'), 'не удается подключиться ios');
    assert.equal(normaliseKnowledgeText('  ---  '), '');
  });

  it('stems the common Russian and English endings to one form', () => {
    const forms = ['подключение', 'подключиться', 'подключения', 'подключить'].map(stemKnowledgeToken);
    assert.equal(new Set(forms).size, 1, `Russian forms stemmed apart: ${forms.join(', ')}`);
    const en = ['connection', 'connecting', 'connected', 'connects'].map(stemKnowledgeToken);
    assert.equal(new Set(en).size, 1, `English forms stemmed apart: ${en.join(', ')}`);
    // Never down to a stub that matches everything.
    assert.equal(stemKnowledgeToken('сеть'), 'сет');
    assert.equal(stemKnowledgeToken('ios'), 'ios');
    assert.equal(stemKnowledgeToken('2fa'), '2fa');
  });

  it('drops stop words and single letters', () => {
    assert.deepStrictEqual(tokeniseKnowledgeText('Как мне это сделать?'), [stemKnowledgeToken('сделать')]);
    assert.deepStrictEqual(tokeniseKnowledgeText('how do I'), []);
  });
});

describe('knowledge chunking', () => {
  it('cuts an instruction at its headings and keeps the heading path, without the page title', () => {
    const chunks = chunkKnowledgeDocument(TROUBLESHOOTING);
    assert.deepStrictEqual(
      chunks.map((chunk) => chunk.heading),
      [
        'Не удаётся подключиться › 1. Проверьте интернет-соединение',
        'Не удаётся подключиться › 2. Перезапусти приложение',
        'Медленная скорость',
        'Ошибка авторизации',
      ],
    );
    // A heading with no text of its own («Не удаётся подключиться») is not a chunk.
    assert.ok(chunks.every((chunk) => chunk.text.length > 0));
    assert.equal(chunks[0].title, 'Решение проблем');
  });

  it('keeps an FAQ item whole and cuts an over-long section at paragraph breaks', () => {
    assert.equal(chunkKnowledgeDocument(FAQ_REFUND).length, 1);
    const paragraph = 'Абзац с текстом инструкции. '.repeat(20).trim();
    const long: KnowledgeDocument = {
      source: 'instruction',
      id: 'long',
      title: 'Длинная',
      content: `## Раздел\n${Array.from({ length: 8 }, () => paragraph).join('\n\n')}`,
    };
    const chunks = chunkKnowledgeDocument(long);
    assert.ok(chunks.length > 1);
    assert.ok(chunks.every((chunk) => chunk.text.length <= KNOWLEDGE_CHUNK_MAX_CHARS));
    assert.ok(chunks.every((chunk) => chunk.heading === 'Раздел'));
  });
});

describe('searchKnowledgeChunks', () => {
  it('answers a Russian question with the section that is about it', () => {
    const hits = searchKnowledgeChunks('Почему такая медленная скорость?', CORPUS);
    assert.equal(hits[0]?.documentId, 'ins-troubleshooting');
    assert.equal(hits[0]?.heading, 'Медленная скорость');

    const auth = searchKnowledgeChunks('ошибка авторизации в приложении', CORPUS);
    assert.equal(auth[0]?.heading, 'Ошибка авторизации');
  });

  it('finds an FAQ answer by an inflected word of its question', () => {
    const hits = searchKnowledgeChunks('хочу возврат денег', CORPUS);
    assert.equal(hits[0]?.documentId, 'faq-refund');
    assert.equal(hits[0]?.source, 'faq');
  });

  it('answers an English question', () => {
    const hits = searchKnowledgeChunks('How do I install Happ?', CORPUS);
    assert.equal(hits[0]?.documentId, 'ins-happ');
    assert.equal(hits[0]?.heading, 'Installation');
  });

  it('weighs a word in a heading over the same word in a body', () => {
    // «приложение» is in the body of «Ошибка авторизации» and in the heading of
    // «Перезапусти приложение»: the heading wins.
    const hits = searchKnowledgeChunks('приложение', CORPUS);
    assert.equal(hits[0]?.heading, 'Не удаётся подключиться › 2. Перезапусти приложение');
    assert.ok(hits.length >= 2);
    assert.ok(hits[0].score > hits[1].score);
  });

  it('finds nothing for an empty or stop-word-only query', () => {
    assert.deepStrictEqual(searchKnowledgeChunks('', CORPUS), []);
    assert.deepStrictEqual(searchKnowledgeChunks('   ?!  ', CORPUS), []);
    assert.deepStrictEqual(searchKnowledgeChunks('как это и что', CORPUS), []);
  });

  it('finds nothing when no chunk shares a word with the question', () => {
    assert.deepStrictEqual(searchKnowledgeChunks('квантовая физика', CORPUS), []);
    assert.deepStrictEqual(searchKnowledgeChunks('скорость', []), []);
  });

  it('stops at the limit and keeps the rendered answer inside the budget', () => {
    const many: KnowledgeDocument[] = Array.from({ length: 12 }, (_, index) => ({
      source: 'faq',
      id: `faq-${index}`,
      title: `Оплата, вопрос ${index}`,
      content: `Про оплату. ${'Подробности. '.repeat(30)}`,
    }));
    assert.equal(searchKnowledgeChunks('оплата', many, { limit: 3 }).length, 3);

    const budget = 1_000;
    const hits = searchKnowledgeChunks('оплата', many, { limit: 10, budgetChars: budget });
    assert.ok(hits.length >= 1 && hits.length < 10, `expected the budget to cut the list, got ${hits.length}`);
    assert.ok(renderKnowledgeForPrompt(hits).length <= budget);
  });

  it('cuts the best chunk to fit rather than answering with nothing', () => {
    const hits = searchKnowledgeChunks('медленная скорость', CORPUS, { budgetChars: 60 });
    assert.equal(hits.length, 1);
    assert.equal(hits[0].heading, 'Медленная скорость');
    assert.ok(hits[0].text.endsWith('…'));
    assert.ok(renderKnowledgeForPrompt(hits).length <= 60);
  });
});
