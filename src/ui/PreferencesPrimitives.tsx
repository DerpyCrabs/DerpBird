import { view, type JSX } from 'effectweb';
import X from '@effectweb/lucide/icons/x';
import { ShellDialog } from './Overlay';

export {
  PreferenceSection,
  PreferenceField,
  PreferenceCheckbox,
} from '@derpycrabs/ui';

export type PreferencesDialogProps = {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly theme?: 'dark' | 'light';
  readonly children?: JSX.Element;
  readonly trigger: () => HTMLElement | null;
  readonly initialFocus?: () => HTMLElement | null;
  readonly onDismiss: () => void;
};

/** Opt-in design primitives: styles are contained by .preferences-theme. */
export const PreferencesDialog = view<PreferencesDialogProps>((props) => (
  <ShellDialog
    class={`preferences-theme pref-dialog${props.theme === 'light' ? ' pref-light' : ''}`}
    aria-labelledby={`${props.id}-title`}
    aria-describedby={`${props.id}-description`}
    trigger={props.trigger}
    restoreFocus={true}
    initialFocus={props.initialFocus}
    onDismiss={props.onDismiss}
  >
    <header class="pref-dialog-heading">
      <h2 id={`${props.id}-title`}>{props.title}</h2>
      <button class="pref-icon-button" type="button" aria-label="Close dialog" onClick={props.onDismiss}>
        <X size={18} />
      </button>
    </header>
    <p class="pref-dialog-description" id={`${props.id}-description`}>
      {props.description}
    </p>
    {props.children}
  </ShellDialog>
));
