import { createRoot } from 'react-dom/client';
import { AiConnect } from '@tensorpass/aiconnect';
import { AiConnectProvider } from '@tensorpass/aiconnect-react';
import '@tensorpass/aiconnect-react/styles.css';
import { App } from './App.tsx';
import './styles.css';

const siteKey = import.meta.env.VITE_TENSORPASS_SITE_KEY as string | undefined;
const client = new AiConnect(siteKey ? { siteKey } : {});

createRoot(document.getElementById('root')!).render(
  <AiConnectProvider client={client} locale="en"><App /></AiConnectProvider>,
);
