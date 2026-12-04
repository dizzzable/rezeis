/**
 * Detector accuracy — how often each detector was wrong, per its own operators.
 *
 * WHY IT IS HERE AND NOT IN SETTINGS → ANTI-FRAUD.
 * ───────────────────────────────────────────────
 * The thresholds this report informs are edited in the settings tab, so that
 * was the other candidate. Three things put it on the fraud page instead:
 *
 *   1. RBAC. The endpoint behind it is gated on `fraud_signals:view`, matching
 *      every other read on `AdminFraudController`. This whole page is gated on
 *      the same permission; the settings tab is gated on `settings:view`. A
 *      card in the settings tab would therefore either 403 for a
 *      settings-only operator or be hidden from them — an unexplained hole in
 *      a form — while a fraud analyst without `settings:view` could not reach
 *      it at all. Here, everyone who can see the page can see the report.
 *   2. The data is this page's own output. The "Dismiss — false positive"
 *      control that produces every number in the table is in the row actions a
 *      few hundred pixels below. The feedback loop closes where it is created,
 *      and an operator can go straight from "this code is 60% false positives"
 *      to the signals that made it so.
 *   3. It is a report, and this page is where the reports are — counters,
 *      trend, top offenders, held candidates. The settings tab is a form.
 *
 * The tuning operator is not left to find it: the anti-fraud settings tab
 * carries a link here, gated on the same `fraud_signals:view` so it only
 * appears to somebody who can actually follow it.
 *
 * STRICTLY READ-ONLY? NO LONGER — and the exception is deliberately narrow.
 * The REPORT is still read-only: nothing here transitions a signal to shape a
 * number, and the endpoint behind it is `groupBy` only. What the panel gained is
 * the ONE bulk action its own numbers point at: "dismiss all open" for a code
 * whose false-positive rate says the detector is noisy. Clearing those rows one
 * by one is what made a noisy detector's backlog un-clearable, and the operator
 * reading this table is exactly the person who has decided the code is wrong.
 *
 * The action goes through the same `POST /signals/bulk-transition` as the
 * queue's selection, with `filter: { code, status: 'OPEN' }` — never an id list,
 * because the report does not carry ids and "the open ones I can see" would be
 * wrong for any code whose backlog does not fit on one page. It is gated on
 * `fraud_signals:resolve`, like every other verdict, and the confirmation
 * states the count from this very table before anything moves.
 */
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertCircle, Gauge } from 'lucide-react';
import { toast } from 'sonner';

import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@/components/ui/tooltip';
import { useHasPermission } from '@/features/rbac/permission-gate';
import {
  BulkTransitionConfirmDialog,
  type BulkTransitionRequest,
} from './bulk-transition-dialog';
import {
  bulkTransitionFraudSignals,
  getDetectorAccuracy,
  type DetectorAccuracyRow,
} from './fraud-api';

const WINDOW_OPTIONS = [7, 30, 90] as const;

/**
 * Where a dismissal rate stops being a curiosity and starts being a reason to
 * change a threshold. Presentation only — the server decides whether a rate is
 * shown at all, and nothing here feeds back into detection.
 */
const RATE_CONCERNING = 50;
const RATE_NOTABLE = 25;

function rateVariant(rate: number): 'destructive' | 'warning' | 'secondary' {
  if (rate >= RATE_CONCERNING) return 'destructive';
  if (rate >= RATE_NOTABLE) return 'warning';
  return 'secondary';
}

export function DetectorAccuracyPanel() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  // Same gate as the queue's bulk panel: the server answers 403 for anybody
  // without `fraud_signals:resolve`, so the control is not offered either.
  const canResolve = useHasPermission('fraud_signals', 'resolve');
  const [days, setDays] = useState<number>(30);
  const [dismissTarget, setDismissTarget] = useState<DetectorAccuracyRow | null>(null);

  const { data, isLoading, error } = useQuery({
    queryKey: ['admin', 'fraud', 'detector-accuracy', days],
    queryFn: () => getDetectorAccuracy(days),
  });

  const dismissAllMutation = useMutation({
    mutationFn: (target: DetectorAccuracyRow) =>
      // By CODE and CURRENT status, never by row ids: the report carries no ids,
      // and "the open rows on this page" would leave the rest of the backlog
      // behind for a code whose whole problem is that the backlog is large.
      bulkTransitionFraudSignals({
        status: 'DISMISSED',
        filter: { code: target.code, status: 'OPEN' },
      }),
    onSuccess: (result) => {
      toast.success(
        t('fraudPage.bulk.done', {
          defaultValue: '{{count}} signals updated',
          count: result.updated,
        }),
      );
      setDismissTarget(null);
      // The accuracy report, the queue and its counters all moved.
      queryClient.invalidateQueries({ queryKey: ['admin', 'fraud'] });
    },
    onError: (err) =>
      toast.error(t('fraudPage.toast.updateFailed', { message: (err as Error).message })),
  });

  const dismissRequest: BulkTransitionRequest | null = dismissTarget
    ? {
        status: 'DISMISSED',
        description: t('fraudPage.accuracy.dismissAllConfirm', {
          defaultValue:
            'Dismiss every open signal raised by {{code}} as a false positive? ' +
            '{{count}} open signal(s) for this code; the action covers all of them, ' +
            'not just the rows shown.',
          code: dismissTarget.code,
          count: dismissTarget.open,
        }),
      }
    : null;

  return (
    // Its own provider, like `fraud-version-info.tsx` and the dashboard health
    // card: this panel has to render correctly wherever it is mounted and in a
    // test harness that wires only the query client and i18n.
    <TooltipProvider delayDuration={200}>
    <Card>
      <CardHeader className="pb-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <CardTitle className="flex items-center gap-2 text-base">
              <Gauge className="h-4 w-4" />
              {t('fraudPage.accuracy.title')}
            </CardTitle>
            <CardDescription>{t('fraudPage.accuracy.subtitle')}</CardDescription>
          </div>
          <Select value={String(days)} onValueChange={(value) => setDays(Number(value))}>
            <SelectTrigger className="h-8 w-36 text-xs">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {WINDOW_OPTIONS.map((option) => (
                <SelectItem key={option} value={String(option)}>
                  {t('fraudPage.accuracy.window', { count: option })}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </CardHeader>
      <CardContent>
        {isLoading ? (
          <div className="space-y-2">
            {Array.from({ length: 4 }).map((_, idx) => (
              <Skeleton key={idx} className="h-9 w-full" />
            ))}
          </div>
        ) : error ? (
          <Alert variant="destructive">
            <AlertCircle className="h-4 w-4" />
            <AlertTitle>{t('fraudPage.errors.title')}</AlertTitle>
            <AlertDescription>{t('fraudPage.accuracy.loadFailed')}</AlertDescription>
          </Alert>
        ) : !data || data.rows.length === 0 ? (
          // An empty window is a real answer, not a failure: no detector raised
          // anything in the period. Said in words rather than shown as an empty
          // table, which reads as a broken page.
          <p className="py-8 text-center text-sm text-muted-foreground">
            {t('fraudPage.accuracy.empty', { count: data?.windowDays ?? days })}
          </p>
        ) : (
          <>
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>{t('fraudPage.accuracy.columns.code')}</TableHead>
                    <TableHead className="w-20 text-right">
                      {t('fraudPage.accuracy.columns.opened')}
                    </TableHead>
                    <TableHead className="w-20 text-right">
                      {t('fraudPage.accuracy.columns.stillOpen')}
                    </TableHead>
                    <TableHead className="w-24 text-right">
                      {t('fraudPage.accuracy.columns.resolved')}
                    </TableHead>
                    <TableHead className="w-24 text-right">
                      {t('fraudPage.accuracy.columns.dismissed')}
                    </TableHead>
                    <TableHead className="w-32 text-right">
                      {t('fraudPage.accuracy.columns.falsePositiveRate')}
                    </TableHead>
                    {canResolve && (
                      <TableHead className="w-40 text-right">
                        {t('fraudPage.accuracy.columns.actions', {
                          defaultValue: 'Actions',
                        })}
                      </TableHead>
                    )}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {data.rows.map((row) => (
                    <AccuracyRow
                      key={row.code}
                      row={row}
                      minAdjudicated={data.minAdjudicatedForRate}
                      canResolve={canResolve}
                      onDismissAll={setDismissTarget}
                    />
                  ))}
                </TableBody>
              </Table>
            </div>
            <p className="mt-3 text-xs text-muted-foreground">
              {t('fraudPage.accuracy.footnote', { count: data.minAdjudicatedForRate })}
            </p>
          </>
        )}
      </CardContent>
    </Card>
    <BulkTransitionConfirmDialog
      request={dismissRequest}
      pending={dismissAllMutation.isPending}
      onCancel={() => setDismissTarget(null)}
      onConfirm={() => {
        if (dismissTarget !== null) dismissAllMutation.mutate(dismissTarget);
      }}
    />
    </TooltipProvider>
  );
}

function AccuracyRow({
  row,
  minAdjudicated,
  canResolve,
  onDismissAll,
}: {
  row: DetectorAccuracyRow;
  minAdjudicated: number;
  canResolve: boolean;
  onDismissAll: (row: DetectorAccuracyRow) => void;
}) {
  const { t } = useTranslation();
  return (
    <TableRow>
      <TableCell className="font-mono text-xs">{row.code}</TableCell>
      <TableCell className="text-right tabular-nums">{row.total}</TableCell>
      <TableCell className="text-right tabular-nums text-muted-foreground">
        {row.open + row.acknowledged}
      </TableCell>
      {/* The split matters: only the operator half of `resolved` is a verdict,
          and the system half is what a naive rate would silently swallow. */}
      <TableCell className="text-right tabular-nums">
        <Tooltip>
          <TooltipTrigger asChild>
            <span className="cursor-help border-b border-dotted border-muted-foreground/50">
              {row.operatorResolved}
              <span className="text-muted-foreground"> (+{row.autoResolved})</span>
            </span>
          </TooltipTrigger>
          <TooltipContent>{t('fraudPage.accuracy.resolvedHint')}</TooltipContent>
        </Tooltip>
      </TableCell>
      <TableCell className="text-right tabular-nums">{row.dismissed}</TableCell>
      <TableCell className="text-right">
        {row.falsePositiveRate === null ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <span className="cursor-help text-xs text-muted-foreground">
                {t('fraudPage.accuracy.notEnoughData')}
              </span>
            </TooltipTrigger>
            <TooltipContent>
              {t('fraudPage.accuracy.notEnoughDataHint', {
                adjudicated: row.adjudicated,
                required: minAdjudicated,
              })}
            </TooltipContent>
          </Tooltip>
        ) : (
          <Tooltip>
            <TooltipTrigger asChild>
              <Badge variant={rateVariant(row.falsePositiveRate)} className="tabular-nums">
                {row.falsePositiveRate}%
              </Badge>
            </TooltipTrigger>
            <TooltipContent>
              {t('fraudPage.accuracy.rateHint', {
                dismissed: row.dismissed,
                adjudicated: row.adjudicated,
              })}
            </TooltipContent>
          </Tooltip>
        )}
      </TableCell>
      {canResolve && (
        <TableCell className="text-right">
          {/* Disabled at zero OPEN rows: nothing to dismiss, and an enabled
              button that always answers "0 updated" teaches the operator that
              the control is unreliable. The count in the tooltip is the table's
              own `open`, which is also what the confirmation restates. */}
          <Tooltip>
            <TooltipTrigger asChild>
              <span>
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-7 text-xs"
                  disabled={row.open === 0}
                  onClick={() => onDismissAll(row)}
                >
                  {t('fraudPage.accuracy.dismissAllOpen', {
                    defaultValue: 'Dismiss all open',
                  })}
                </Button>
              </span>
            </TooltipTrigger>
            <TooltipContent>
              {t('fraudPage.accuracy.dismissAllOpenHint', {
                defaultValue: 'Open signals for this detector: {{count}}',
                count: row.open,
              })}
            </TooltipContent>
          </Tooltip>
        </TableCell>
      )}
    </TableRow>
  );
}
