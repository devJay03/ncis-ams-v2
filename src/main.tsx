import { createRoot } from 'react-dom/client'
import '@fontsource-variable/inter'
import './styles.css'
import { App } from './app'
import { WindowTitleBar } from './components/window-title-bar'

createRoot(document.getElementById('root')!).render(<>
  <WindowTitleBar />
  <App />
</>)
