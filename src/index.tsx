import { render } from 'solid-js/web';
import App from './App';
import { ShownViewContext } from './lib/dialog-stack';
import { shownView } from './store/project-pages';

render(
  () => (
    <ShownViewContext.Provider value={shownView}>
      <App />
    </ShownViewContext.Provider>
  ),
  document.getElementById('root') as HTMLElement,
);
