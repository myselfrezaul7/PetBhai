import React from 'react';
import ReactDOM from 'react-dom/client';
import { Capacitor } from '@capacitor/core';
import App from './App';
import ErrorBoundary from './components/ErrorBoundary';
import './index.css';

try {
  if (Capacitor.isNativePlatform()) {
    document.documentElement.classList.add('android-native');
  }
} catch {
  // ignore in non-browser environments
}

const rootElement = document.getElementById('root');
if (!rootElement) {
  throw new Error('Could not find root element to mount to');
}

const root = ReactDOM.createRoot(rootElement);
root.render(
  <React.StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </React.StrictMode>
);
