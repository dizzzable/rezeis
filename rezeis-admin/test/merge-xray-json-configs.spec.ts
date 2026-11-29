import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { mergeXrayJsonConfigs, readXrayJsonConfigs } from '../src/modules/subscription-parts/utils/merge-xray-json-configs.util';

type Config = Record<string, unknown> & { remarks?: unknown; outbounds: Array<Record<string, unknown>> };

// Remnawave's default Xray JSON template (remnawave/backend `default-templates.ts`).
const TEMPLATE = {
  dns: { servers: ['1.1.1.1', '1.0.0.1'], queryStrategy: 'UseIP' },
  routing: {
    rules: [{ type: 'field', protocol: ['bittorrent'], outboundTag: 'direct' }],
    domainMatcher: 'hybrid',
    domainStrategy: 'IPIfNonMatch',
  },
  inbounds: [
    { tag: 'socks', port: 10808, listen: '127.0.0.1', protocol: 'socks', settings: { udp: true, auth: 'noauth' } },
    { tag: 'http', port: 10809, listen: '127.0.0.1', protocol: 'http', settings: { allowTransparent: false } },
  ],
  outbounds: [
    { tag: 'direct', protocol: 'freedom' },
    { tag: 'block', protocol: 'blackhole' },
  ],
};

// One server as `xray-json.generator.service.ts` writes it: the template, the
// server's outbound in front of the template's, its name in `remarks`, and for
// Happ and INCY a description in `meta`.
function server(remarks: string, address: string, description?: string): Config {
  const proxy = {
    tag: 'proxy',
    protocol: 'vless',
    settings: {
      vnext: [{ address, port: 443, users: [{ id: '11111111-1111-1111-1111-111111111111', encryption: 'none', flow: 'xtls-rprx-vision' }] }],
    },
    streamSettings: {
      network: 'tcp',
      security: 'reality',
      realitySettings: { serverName: 'www.microsoft.com', fingerprint: 'chrome', publicKey: 'SbVKOEMjK0sIlbwg4akyBg5mL5KZwwB-ed4eEE7YnRc', shortId: '0123abcd' },
      tcpSettings: {},
    },
  };
  return {
    ...TEMPLATE,
    outbounds: [proxy, ...TEMPLATE.outbounds],
    remarks,
    ...(description === undefined ? {} : { meta: { serverDescription: description } }),
  };
}

const render = (configs: readonly Config[]): string => JSON.stringify(configs, null, 0);
const MAIN = render([server('🇳🇱 Нидерланды', 'nl.example.com'), server('🇩🇪 Германия', 'de.example.com')]);
const BYPASS = render([server('Москва', 'msk.example.com', 'Белые списки'), server('Санкт-Петербург', 'spb.example.com')]);

const parse = (body: string | null): Config[] => JSON.parse(body ?? 'null') as Config[];
const merge = (primary: string, secondary: string): string | null =>
  mergeXrayJsonConfigs({ primary, secondary, secondaryLabel: 'Обход' });

describe('reading an Xray JSON subscription', () => {
  it('reads the array of whole configs Remnawave answers Happ and v2rayN', () => {
    assert.equal(readXrayJsonConfigs(MAIN)?.length, 2);
    assert.deepEqual(readXrayJsonConfigs('[]'), []);
  });

  it('leaves a sing-box config, a single Xray config, a list and a broken document to someone else', () => {
    assert.equal(readXrayJsonConfigs('{"outbounds":[{"tag":"direct","type":"direct"}]}'), null);
    assert.equal(readXrayJsonConfigs(JSON.stringify(server('NL', 'nl.example.com'))), null);
    assert.equal(readXrayJsonConfigs('["vless://u@h:443#NL"]'), null);
    assert.equal(readXrayJsonConfigs('[{"remarks":"NL"}]'), null);
    assert.equal(readXrayJsonConfigs('vless://u@h:443#NL'), null);
    assert.equal(readXrayJsonConfigs('[{"outbounds":'), null);
    assert.equal(readXrayJsonConfigs(''), null);
  });
});

describe('merging the two parts into one Xray JSON subscription', () => {
  it('lists the first part\'s configs, then the second part\'s signed with its label', () => {
    const merged = parse(merge(MAIN, BYPASS));
    assert.deepEqual(
      merged.map((config) => config.remarks),
      ['🇳🇱 Нидерланды', '🇩🇪 Германия', 'Обход · Москва', 'Обход · Санкт-Петербург'],
    );
  });

  it('changes nothing but the name: every config stays whole, the first part\'s to the byte', () => {
    const body = merge(MAIN, BYPASS) ?? '';
    const merged = parse(body);
    assert.deepEqual(merged.slice(0, 2), parse(MAIN));
    assert.deepEqual(
      merged.slice(2).map(({ remarks: _remarks, ...rest }) => rest),
      parse(BYPASS).map(({ remarks: _remarks, ...rest }) => rest),
    );
    assert.deepEqual(merged[2]?.['meta'], { serverDescription: 'Белые списки' });
    assert.deepEqual(Object.keys(merged[2] ?? {}), Object.keys(parse(BYPASS)[0] ?? {}));
    assert.ok(body.startsWith(MAIN.slice(0, -1)));
    assert.doesNotMatch(body, /\n/);
  });

  it('signs Remnawave\'s placeholder of a spent part, and a config that came without a name', () => {
    const spent = render([server('🚨 Трафик закончился', '0.0.0.0')]);
    assert.equal(parse(merge(MAIN, spent))[2]?.remarks, 'Обход · 🚨 Трафик закончился');
    const { remarks: _remarks, ...nameless } = server('x', 'msk.example.com');
    assert.equal(parse(merge(MAIN, JSON.stringify([nameless])))[2]?.remarks, 'Обход');
  });

  it('keeps a first-part config that balances over its own outbounds exactly as it is', () => {
    // What a template with Remnawave's injector produces: one config, several
    // outbounds, a balancer over them. The second part never joins it.
    const balanced: Config = {
      ...server('⚡ Авто', 'nl.example.com'),
      routing: { balancers: [{ tag: 'auto', selector: ['proxy'] }], rules: [{ type: 'field', network: 'tcp,udp', balancerTag: 'auto' }] },
      observatory: { subjectSelector: ['proxy'], probeUrl: 'https://www.gstatic.com/generate_204' },
    };
    const merged = parse(merge(render([balanced]), BYPASS));
    assert.deepEqual(merged[0], balanced);
    assert.equal(merged.length, 3);
  });
});

describe('what the Xray JSON merge refuses, leaving the first part alone', () => {
  it('refuses a part that is not an array of Xray configs', () => {
    assert.equal(merge(MAIN, 'vless://u@h:443#Moscow'), null);
    assert.equal(merge(MAIN, '{"outbounds":[]}'), null);
    assert.equal(merge(MAIN, ''), null);
    assert.equal(merge('[{"outbounds":', BYPASS), null);
  });

  it('answers the first part untouched, byte for byte, when the second has no config to add', () => {
    assert.equal(merge(MAIN, '[]'), MAIN);
  });
});
