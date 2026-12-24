import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

/**
 * Dependency security floor
 * ─────────────────────────
 * Five Trivy alerts were open against the published image at once, and every
 * one of them was a transitive package sitting one patch release below its
 * fix. Two of the five were held there by this repository itself: `overrides`
 * carried `fast-uri: "3.1.4"` and `js-yaml: "4.3.0"`, exact versions added to
 * force an upgrade at some earlier moment. An exact override is not a floor,
 * it is a ceiling — the day the pinned version becomes the vulnerable one, the
 * pin is what keeps it installed, and `npm update` cannot move it.
 *
 * So this file asserts two separate things:
 *
 *   1. no lockfile in this repository resolves one of these packages below the
 *      version that fixed it, and
 *   2. every override in both manifests stays expressed as a range, so the next
 *      patch is picked up instead of frozen out. EVERY one, nested entries
 *      included: this used to check a hand-kept list of three names, and
 *      `multer: "2.2.0"` sat outside that list as an exact pin until an
 *      advisory landed on 2.2.0 (11.09.2026) and the pin held the image on it.
 *      A `$name` reference is allowed — it takes the root manifest's own range.
 *
 * The floor is keyed by major, because a lockfile legitimately holds several
 * majors of the same package side by side (jsdom pulls undici 7 while the app
 * uses undici 8) and each line has its own fix. A major absent from the table
 * is not asserted: this guards the versions we know were vulnerable, it does
 * not claim to know about versions that did not exist when it was written.
 */

type Floor = {
  readonly package: string;
  readonly major: number;
  readonly min: string;
  readonly advisory: string;
};

const FLOORS: readonly Floor[] = [
  { package: 'axios', major: 1, min: '1.22.0', advisory: 'CVE-2026-139876 and CVE-2026-144616' },
  { package: 'semver', major: 6, min: '6.3.2', advisory: 'CVE-2026-137201' },
  { package: 'semver', major: 7, min: '7.8.6', advisory: 'CVE-2026-137201' },
  { package: 'mysql2', major: 3, min: '3.25.0', advisory: 'CVE-2026-139877' },
  { package: 'es-toolkit', major: 1, min: '1.53.1', advisory: 'CVE-2026-144776' },
  {
    package: 'socket.io-parser',
    major: 4,
    min: '4.2.7',
    advisory: 'CVE-2026-69185 — a packet declaring zero attachments leaves the ' +
      'reconstructor armed, so every following binary frame is buffered forever',
  },
  {
    package: 'ip-address',
    major: 10,
    min: '10.3.1',
    advisory: 'CVE-2026-69192 (also 69198, 54272) — leading-zero octets decoded ' +
      'as decimal while the resolver reads them as octal',
  },
  {
    package: 'fast-uri',
    major: 3,
    min: '3.1.5',
    advisory: 'CVE-2026-18446 — a backslash authority introducer parses as path, ' +
      'so fast-uri and the WHATWG parser disagree about the host',
  },
  {
    package: 'js-yaml',
    major: 4,
    min: '4.3.1',
    advisory: 'GHSA — quadratic CPU consumption resolving !!omap',
  },
  {
    package: 'brace-expansion',
    major: 5,
    min: '5.0.9',
    advisory: 'GHSA — denial of service via unbounded intermediate arrays',
  },
  {
    package: 'postcss',
    major: 8,
    min: '8.5.23',
    advisory: 'GHSA-fxqj-rqcc-2cmp — attacker-controlled sourceMappingURL reads ' +
      'arbitrary .map files when `from` is unset',
  },
  {
    package: 'undici',
    major: 7,
    min: '7.29.0',
    advisory: 'GHSA-8xcm-r25x-g524 and others — response desynchronization and ' +
      'cross-user disclosure',
  },
];

// Affected intervals from the web npm audit on 2026-12-15. Check the
// underlying packages, including nested copies, not every parent named by
// npm. Several fixes cross a major boundary. In particular Workbox 7.4.1
// requests glob 11, so a lockfile refresh must keep its scoped override.
// Each row holds the package, first affected version and first fixed version.
const WEB_SECURITY_RANGES = [
  ['cross-spawn', '7.0.0', '7.1.1'],
  ['follow-redirects', '1.16.0', '1.16.2'],
  ['i18next', '0.0.0', '26.3.4'],
  ['react-router', '8.0.0', '8.5.1'],
  ['ws', '8.0.0', '8.23.0'],
  ['zod', '0.0.0', '4.6.6'],
  ['@vitest/mocker', '2.1.0', '4.1.12'],
  ['brace-expansion', '4.0.0', '5.0.12'],
  ['fast-uri', '3.0.0', '3.1.9'],
  ['glob', '0.0.0', '14.0.6'],
  ['minimatch', '7.0.0', '11.0.8'],
  ['serialize-javascript', '0.0.0', '7.1.3'],
  ['terser', '5.0.0', '5.51.3'],
  ['undici', '7.0.0', '7.30.1'],
  ['vite', '8.0.0', '8.1.6'],
] as const;

const LOCKFILES: readonly string[] = ['package-lock.json', 'web/package-lock.json'];
const MANIFESTS: readonly string[] = ['package.json', 'web/package.json'];

const repositoryRoot = path.resolve(__dirname, '..');

function readJson(relativePath: string): Record<string, unknown> {
  const absolute = path.join(repositoryRoot, relativePath);
  return JSON.parse(readFileSync(absolute, 'utf8')) as Record<string, unknown>;
}

/** Concrete `x.y.z` from a lockfile — never a range, so a numeric compare is enough. */
function compareVersions(left: string, right: string): number {
  const leftParts = left.split('.').map((part) => Number.parseInt(part, 10));
  const rightParts = right.split('.').map((part) => Number.parseInt(part, 10));
  for (let index = 0; index < 3; index += 1) {
    const difference = (leftParts[index] ?? 0) - (rightParts[index] ?? 0);
    if (difference !== 0) {
      return difference;
    }
  }
  return 0;
}

type Installed = { readonly path: string; readonly version: string };

function collectInstalled(lockfile: string, packageName: string): Installed[] {
  const lock = readJson(lockfile);
  const packages = (lock['packages'] ?? {}) as Record<string, { version?: string }>;
  const found: Installed[] = [];
  for (const [entryPath, node] of Object.entries(packages)) {
    const segments = entryPath.split('node_modules/');
    if (segments.length < 2) {
      continue;
    }
    if (segments[segments.length - 1] !== packageName) {
      continue;
    }
    const version = node.version;
    if (typeof version === 'string' && version.length > 0) {
      found.push({ path: entryPath, version });
    }
  }
  return found;
}

type OverrideLeaf = { readonly path: string; readonly value: unknown };

/**
 * Every leaf of an `overrides` map, with the names that lead to it. npm nests
 * overrides under the dependent they apply to (`{ "@nestjs/throttler": {
 * "@nestjs/common": "$@nestjs/common" } }`) and spells the package's own version
 * `"."` inside such an object, so one level is not enough.
 */
function overrideLeaves(overrides: Record<string, unknown>, trail: readonly string[] = []): OverrideLeaf[] {
  return Object.entries(overrides).flatMap(([name, value]) =>
    value !== null && typeof value === 'object' && !Array.isArray(value)
      ? overrideLeaves(value as Record<string, unknown>, [...trail, name])
      : [{ path: [...trail, name].join(' > '), value }],
  );
}

/**
 * The overrides that freeze a version: anything that is not a range (`^`, `~`,
 * `>=`) and not a `$name` reference, which defers to the root manifest's range.
 */
function frozenOverrides(overrides: Record<string, unknown>): string[] {
  return overrideLeaves(overrides)
    .filter(({ value }) => typeof value !== 'string' || !(value.startsWith('$') || /^[\^~]|^>=/.test(value)))
    .map(({ path: leafPath, value }) => `${leafPath}: ${JSON.stringify(value)}`);
}

describe('dependency security floor', () => {
  for (const lockfile of LOCKFILES) {
    for (const floor of FLOORS) {
      it(`${lockfile}: ${floor.package}@${floor.major}.x stays at or above ${floor.min}`, () => {
        const installed = collectInstalled(lockfile, floor.package).filter(
          (entry) => Number.parseInt(entry.version.split('.')[0] ?? '', 10) === floor.major,
        );

        // Not every package is present in every tree, and that is fine —
        // the assertion is about the copies that ARE resolved.
        for (const entry of installed) {
          assert.ok(
            compareVersions(entry.version, floor.min) >= 0,
            `${lockfile} resolves ${entry.path} to ${floor.package}@${entry.version}, ` +
              `below the ${floor.min} that fixed ${floor.advisory}`,
          );
        }
      });
    }
  }

  it('uses the fixed cron-parser API for both automation and BullMQ, including nested copies', () => {
    const parsers = collectInstalled('package-lock.json', 'cron-parser');
    assert.ok(parsers.length > 0);
    for (const entry of parsers) {
      assert.ok(compareVersions(entry.version, '5.10.1') >= 0, entry.path + ' falls below the CVE-2026-137058 fix');
    }
  });

  for (const [name, first, fixed] of WEB_SECURITY_RANGES) {
    it(`web/package-lock.json: excludes ${name} >=${first} <${fixed}`, () => {
      for (const entry of collectInstalled('web/package-lock.json', name)) {
        assert.ok(
          compareVersions(entry.version, first) < 0 || compareVersions(entry.version, fixed) >= 0,
          `${entry.path} resolves to ${entry.version} in the affected range [${first}, ${fixed})`,
        );
      }
    });
  }

  it('the override walk reaches nested entries and lets $references through', () => {
    // Anti-vacuity for the case below: a walk that read one level, or let
    // everything through, would agree that no manifest pins anything.
    assert.deepEqual(
      frozenOverrides({
        caret: '^1.2.3',
        tilde: '~1.2.3',
        floor: '>=1.2.3',
        pinned: '1.2.3',
        '@scope/dependent': { '@scope/dep': '$@scope/dep', '.': '^2.0.0', deeper: { leaf: '4.5.6' } },
        notAVersion: 7,
      }),
      ['pinned: "1.2.3"', '@scope/dependent > deeper > leaf: "4.5.6"', 'notAVersion: 7'],
    );
  });

  for (const manifest of MANIFESTS) {
    it(`${manifest}: forced versions are ranges, not frozen pins`, () => {
      const overrides = (readJson(manifest)['overrides'] ?? {}) as Record<string, unknown>;
      assert.deepEqual(
        frozenOverrides(overrides),
        [],
        `${manifest} freezes these overrides. An exact override is a ceiling: when that ` +
          'version turns out to be the vulnerable one, nothing can move off it. Use a ' +
          'range such as "^1.2.3", or a "$name" reference to a root dependency.',
      );
    });
  }
});
