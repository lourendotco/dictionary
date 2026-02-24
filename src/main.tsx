import { createRoot } from 'react-dom/client'
import App from './App.tsx'
import { Suspense } from 'react'
import "./default.css";
import './index.css';

createRoot(document.getElementById('root')!).render(
  <Suspense fallback={<div className="fixed inset-0 flex items-center justify-center">loading...</div>}>
    <App />
  </Suspense>,
)