import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App.js';
import { MinimapWindow } from './views/MinimapWindow.js';
import './styles.css';

// Das Fenster der Minimap lädt dieselbe Oberfläche mit `?view=minimap`
const minimap = new URLSearchParams(window.location.search).get('view') === 'minimap';

createRoot(document.getElementById('root')!).render(<StrictMode>{minimap ? <MinimapWindow /> : <App />}</StrictMode>);
