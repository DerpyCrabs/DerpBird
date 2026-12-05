import { createMenu, MenuPopup } from '@effectweb/base-ui';
import ChevronRight from '@effectweb/lucide/icons/chevron-right';
import { createOverlaySurface } from '@derpycrabs/ui/overlay';
import { observePopupPosition } from '@derpycrabs/ui/overlay-position';
import { controllerView, domBinding, modelOwner, observe, view, type JSX } from 'effectweb';
import { observeShellDismissal, shouldRestoreShellFocus } from '../browser/shell-interaction';
import { Button } from './button';

const shellAdapter = {
  observeExternalDismissal: observeShellDismissal,
  shouldRestoreFocus: shouldRestoreShellFocus,
};

export const ShellPopover = createOverlaySurface('popover', shellAdapter);
export const ShellMenu = createOverlaySurface('menu', shellAdapter);
export const ShellDialog = createOverlaySurface('dialog', shellAdapter);

type SubmenuEntry = {
  readonly closeNow: () => void;
  readonly scheduleClose: (delay?: number) => void;
  readonly contains: (node: Node | null) => boolean;
  readonly isOpen: () => boolean;
};

type ParentMenuCoordinator = {
  readonly entries: Set<SubmenuEntry>;
  active: SubmenuEntry | null;
  readonly dispose: () => void;
};

const menuCoordinators = new WeakMap<Element, ParentMenuCoordinator>();

function coordinatorFor(menuElement: Element): ParentMenuCoordinator {
  const existing = menuCoordinators.get(menuElement);
  if (existing) return existing;
  const entries = new Set<SubmenuEntry>();
  const coordinator: ParentMenuCoordinator = {
    entries,
    active: null,
    dispose: () => {
      menuElement.removeEventListener('pointerover', onPointerOver);
      menuCoordinators.delete(menuElement);
    },
  };
  const onPointerOver = (event: Event) => {
    const active = coordinator.active;
    if (!active || !active.isOpen()) return;
    const target = event.target as Node | null;
    if (target && active.contains(target)) return;
    active.scheduleClose(150);
  };
  menuElement.addEventListener('pointerover', onPointerOver);
  menuCoordinators.set(menuElement, coordinator);
  return coordinator;
}

const submenuPositionBinding = domBinding('submenu-position', (element: HTMLElement) =>
  observePopupPosition(element),
);

export type ShellSubmenuProps = {
  readonly label: string | JSX.Element;
  readonly badge?: string | number | null;
  readonly 'aria-label'?: string;
  readonly class?: string;
  readonly triggerClass?: string;
  readonly disabled?: boolean;
  readonly children?: JSX.Element;
};

/** Cascading flyout submenu for ShellMenu surfaces (hover, click, ArrowRight/ArrowLeft, Escape). */
export const ShellSubmenu = controllerView(
  {
    controller: (props: ShellSubmenuProps) => {
      const owner = modelOwner({ props });
      let triggerEl: HTMLElement | null = null;
      let parentMenuEl: Element | null = null;
      let coordinator: ParentMenuCoordinator | null = null;
      let openTimer: number | undefined;
      let closeTimer: number | undefined;
      let openKeyboard = false;

      const cancelOpen = () => {
        if (openTimer !== undefined) {
          clearTimeout(openTimer);
          openTimer = undefined;
        }
      };
      const cancelClose = () => {
        if (closeTimer !== undefined) {
          clearTimeout(closeTimer);
          closeTimer = undefined;
        }
      };

      const submenu = createMenu({
        defaultOpen: false,
        onOpenChange: (open) => {
          if (!open && coordinator?.active === entry) coordinator.active = null;
        },
      });
      owner.own(submenu.lifetime);

      const closeNow = (restoreFocus = false) => {
        cancelOpen();
        cancelClose();
        if (submenu.source.model().open) submenu.hide();
        if (coordinator?.active === entry) coordinator.active = null;
        if (restoreFocus) triggerEl?.focus();
      };

      const openNow = (viaKeyboard: boolean, event?: Event) => {
        if (owner.read().props.disabled) return;
        cancelOpen();
        cancelClose();
        openKeyboard = viaKeyboard;
        if (coordinator) {
          if (coordinator.active && coordinator.active !== entry) coordinator.active.closeNow();
          coordinator.active = entry;
        }
        submenu.setOpen(true, event ? { reason: 'trigger-press', event } : undefined);
      };

      const scheduleOpen = (delay = 65) => {
        if (owner.read().props.disabled) return;
        cancelClose();
        if (submenu.source.model().open) return;
        cancelOpen();
        openTimer = window.setTimeout(() => {
          openTimer = undefined;
          openNow(false);
        }, delay);
      };

      const scheduleClose = (delay = 180) => {
        cancelOpen();
        if (!submenu.source.model().open) return;
        cancelClose();
        closeTimer = window.setTimeout(() => {
          closeTimer = undefined;
          closeNow(false);
        }, delay);
      };

      const entry: SubmenuEntry = {
        closeNow: () => closeNow(false),
        scheduleClose,
        contains: (node) => {
          if (!node) return false;
          if (triggerEl?.contains(node)) return true;
          const popup = submenu.popup();
          return !!popup && popup.contains(node);
        },
        isOpen: () => submenu.source.model().open,
      };

      const triggerBinding = domBinding('submenu-trigger', (element: HTMLElement) => {
        triggerEl = element;
        submenu.attachTrigger(element);
        parentMenuEl = element.closest('[role="menu"]');
        if (parentMenuEl) {
          coordinator = coordinatorFor(parentMenuEl);
          coordinator.entries.add(entry);
        }
        return () => {
          cancelOpen();
          cancelClose();
          if (coordinator) {
            if (coordinator.active === entry) coordinator.active = null;
            coordinator.entries.delete(entry);
            if (coordinator.entries.size === 0) coordinator.dispose();
            coordinator = null;
          }
          if (submenu.trigger() === element) submenu.attachTrigger(undefined);
          if (triggerEl === element) triggerEl = null;
          parentMenuEl = null;
        };
      });

      const anchor = {
        getBoundingClientRect: () => {
          if (!triggerEl) return new DOMRect(0, 0, 0, 0);
          const triggerRect = triggerEl.getBoundingClientRect();
          const parentRect = parentMenuEl?.getBoundingClientRect();
          if (!parentRect || !parentRect.width) return triggerRect;
          return new DOMRect(parentRect.left, triggerRect.top, parentRect.width, triggerRect.height);
        },
      };

      owner.own(() => {
        cancelOpen();
        cancelClose();
      });

      return {
        source: owner.source,
        lifetime: owner,
        submenu,
        triggerBinding,
        anchor,
        openNow,
        closeNow,
        scheduleOpen,
        scheduleClose,
        cancelOpen,
        cancelClose,
        shouldFocusInitially: () => openKeyboard,
        receive: (next: ShellSubmenuProps) => {
          owner.patch({ props: next });
        },
      };
    },
  },
  view((model) => {
    const props = model.props;
    const {
      submenu,
      triggerBinding,
      anchor,
      openNow,
      closeNow,
      scheduleOpen,
      scheduleClose,
      cancelOpen,
      cancelClose,
      shouldFocusInitially,
    } = model.actions;
    const badgeText =
      props.badge !== undefined && props.badge !== null && String(props.badge) !== ''
        ? String(props.badge)
        : null;
    const popupClass = ['shell-submenu', props.class].filter(Boolean).join(' ');
    const triggerClass = ['shell-submenu-trigger', props.triggerClass]
      .filter(Boolean)
      .join(' ');

    return (
      <div class="shell-submenu-item">
        {observe(submenu.source, (state) => (
          <Button
            variant="ghost"
            role="menuitem"
            class={triggerClass}
            disabled={props.disabled}
            aria-haspopup="menu"
            aria-expanded={state.open}
            aria-controls={`${submenu.id}-popup`}
            data-open={state.open ? '' : undefined}
            use={triggerBinding}
            onPointerEnter={() => scheduleOpen(65)}
            onPointerLeave={() => {
              cancelOpen();
              scheduleClose(180);
            }}
            onClick={(event) => {
              event.stopPropagation();
              openNow(event.detail === 0, event);
            }}
            onKeyDown={(event) => {
              if (event.key === 'ArrowRight') {
                event.preventDefault();
                event.stopPropagation();
                openNow(true, event);
              }
            }}
          >
            <em class="submenu-trigger-label">{props.label}</em>
            {badgeText ? <span class="submenu-trigger-badge">{badgeText}</span> : null}
            <ChevronRight size={14} class="submenu-chevron" aria-hidden="true" />
          </Button>
        ))}
        <MenuPopup
          menu={submenu}
          class={popupClass}
          aria-label={props['aria-label'] ?? (typeof props.label === 'string' ? props.label : undefined)}
          use={submenuPositionBinding}
          anchor={anchor}
          side="right"
          align="start"
          sideOffset={4}
          alignOffset={-6}
          collisionAvoidance={{ side: 'flip', align: 'shift' }}
          initialFocus={shouldFocusInitially}
          finalFocus={() => shouldRestoreShellFocus()}
          onPointerEnter={() => cancelClose()}
          onPointerLeave={() => scheduleClose(180)}
          onKeyDown={(event) => {
            if (event.key === 'ArrowLeft') {
              event.preventDefault();
              event.stopPropagation();
              closeNow(true);
            }
          }}
        >
          {props.children}
        </MenuPopup>
      </div>
    );
  }),
);
