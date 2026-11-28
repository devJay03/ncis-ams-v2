import { useLayoutEffect, useState, type RefObject } from 'react'
import { ChevronDown, ChevronUp } from 'lucide-react'
import { Button } from '@/components/ui/button'

const initialState = { up: false, down: false }

export function ScrollControls({ target }: { target: RefObject<HTMLElement | null> }) {
  const [available, setAvailable] = useState(initialState)

  useLayoutEffect(() => {
    const viewport = target.current
    if (!viewport) return

    const measure = () => {
      const max = viewport.scrollHeight - viewport.clientHeight
      const up = max > 0 && viewport.scrollTop > 0.5
      const down = viewport.scrollTop < max - 0.5
      setAvailable(previous => previous.up === up && previous.down === down ? previous : { up, down })
    }

    const resize = new ResizeObserver(measure)
    const observeContent = () => {
      resize.disconnect()
      resize.observe(viewport)
      for (const child of viewport.children) resize.observe(child)
      measure()
    }

    // Observe the page contents as well as the viewport so loading and filtering update the controls.
    const changes = new MutationObserver(observeContent)
    changes.observe(viewport, { childList: true })
    viewport.addEventListener('scroll', measure, { passive: true })
    observeContent()

    return () => {
      changes.disconnect()
      resize.disconnect()
      viewport.removeEventListener('scroll', measure)
    }
  }, [target])

  function scrollTo(direction: 'up' | 'down') {
    const viewport = target.current
    if (!viewport || !available[direction]) return
    viewport.scrollTo({
      top: direction === 'up' ? 0 : viewport.scrollHeight - viewport.clientHeight,
      behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
    })
  }

  if (!available.up && !available.down) return null
  return <div className="scroll-controls" role="group" aria-label="Main content scroll controls">
    <Button variant="outline" className="icon-button" aria-label="Scroll to top" title="Scroll to top"
      aria-disabled={!available.up} tabIndex={available.up ? undefined : -1} onClick={() => scrollTo('up')}>
      <ChevronUp aria-hidden />
    </Button>
    <Button variant="outline" className="icon-button" aria-label="Scroll to bottom" title="Scroll to bottom"
      aria-disabled={!available.down} tabIndex={available.down ? undefined : -1} onClick={() => scrollTo('down')}>
      <ChevronDown aria-hidden />
    </Button>
  </div>
}
