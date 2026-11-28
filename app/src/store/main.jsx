import { createRoot } from 'react-dom/client';
import { FlagsmithProvider } from '@flagsmith/flagsmith/react';
import Store from './Store.jsx';
import { flagsmith, flagsmithOptions } from '../flagsmith.js';
import './store.css';

// No <StrictMode>: its double mount would fire checkout events twice in dev.
createRoot(document.getElementById('root')).render(
  <FlagsmithProvider flagsmith={flagsmith} options={flagsmithOptions}>
    <Store />
  </FlagsmithProvider>,
);
