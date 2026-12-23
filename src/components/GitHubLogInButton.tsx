import { Show, type JSX } from 'solid-js';
import { GH_LOGIN_COMMAND, saysGhLoggedOut } from '../../electron/shared/gh-login';
import { logInToGitHub } from '../store/github-login';

/** Goes beside a GitHub error and shows only for the one it helps with: gh is not logged in. */
export function GitHubLogInButton(props: {
  message: string;
  /** The task the error is about; its own terminals then run the login. */
  taskId?: string;
  style?: JSX.CSSProperties;
}) {
  return (
    <Show when={saysGhLoggedOut(props.message)}>
      <button
        type="button"
        title={`Opens a terminal that runs "${GH_LOGIN_COMMAND}"`}
        style={props.style}
        onClick={() => logInToGitHub(props.taskId)}
      >
        Log in
      </button>
    </Show>
  );
}
