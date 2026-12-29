import { createRoot } from 'react-dom/client'
import { LoftDemo } from './App'

const root = document.getElementById('loft-demo-root')
if (root) createRoot(root).render(<LoftDemo />)
