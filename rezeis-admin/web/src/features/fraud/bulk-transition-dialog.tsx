/**
 * The confirmation step shared by every bulk transition entry point.
 *
 * There are two of them — the signal queue's selection panel and the
 * detector-accuracy table's "dismiss all open" button — and they must LOOK like
 * one control, because they do the same thing. A second hand-rolled Dialog is
 * how the two screens would drift into asking different questions ("dismiss
 * 12 selected signals?" / "dismiss this detector's signals?") about the same
 * irreversible write.
 *
 * The dialog owns no state and calls no API: the parent decides what the
 * request is and performs it. That keeps the copy of "what will happen" beside
 * the code that knows the number of rows, so the sentence cannot claim a count
 * the caller did not compute.
 */
import { Loader2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import type { FraudBulkTransitionStatus } from './fraud-api';

export interface BulkTransitionRequest {
  readonly status: FraudBulkTransitionStatus;
  /**
   * ALREADY LOCALISED, and deliberately so: only the caller knows whether the
   * batch is "the 12 rows you ticked" or "every signal matching this filter",
   * and that distinction is the whole point of the confirmation.
   */
  readonly description: string;
  /** One note for the whole batch, shown back for a last look. */
  readonly note?: string | null;
}

export function BulkTransitionConfirmDialog({
  request,
  pending,
  onCancel,
  onConfirm,
}: {
  readonly request: BulkTransitionRequest | null;
  readonly pending: boolean;
  readonly onCancel: () => void;
  readonly onConfirm: () => void;
}) {
  const { t } = useTranslation();

  if (!request) return null;

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onCancel();
      }}
    >
      <DialogContent className="max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>
            {t('fraudPage.bulk.confirmTitle', {
              defaultValue: 'Confirm the bulk action',
            })}
          </DialogTitle>
          <DialogDescription>{request.description}</DialogDescription>
        </DialogHeader>
        {request.note ? (
          <div className="space-y-1 rounded-md border bg-muted/40 p-3">
            <p className="text-xs text-muted-foreground">
              {t('fraudPage.bulk.noteLabel', {
                defaultValue: 'Note for the whole batch (optional)',
              })}
            </p>
            <p className="whitespace-pre-wrap break-words text-sm">{request.note}</p>
          </div>
        ) : null}
        <DialogFooter>
          <Button variant="ghost" onClick={onCancel}>
            {t('fraudPage.bulk.cancel', { defaultValue: 'Cancel' })}
          </Button>
          <Button onClick={onConfirm} disabled={pending}>
            {pending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            {t('fraudPage.bulk.confirm', { defaultValue: 'Apply' })}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
