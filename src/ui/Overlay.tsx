import { createOverlaySurface } from '@derpycrabs/ui/overlay';
import { observeShellDismissal, shouldRestoreShellFocus } from '../browser/shell-interaction';

const shellAdapter = {
  observeExternalDismissal: observeShellDismissal,
  shouldRestoreFocus: shouldRestoreShellFocus,
};

export const ShellPopover = createOverlaySurface('popover', shellAdapter);
export const ShellMenu = createOverlaySurface('menu', shellAdapter);
export const ShellDialog = createOverlaySurface('dialog', shellAdapter);
