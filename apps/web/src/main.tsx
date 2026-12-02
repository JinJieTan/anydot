import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App'
import './index.css'

// Earlier versions of the web app ran a service worker for local storage; remove it.
void navigator.serviceWorker?.getRegistrations().then((regs) => {
  for (const r of regs) void r.unregister()
})

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
