import { TriangleAlert } from 'lucide-react'
import { Component, type ErrorInfo, type ReactNode } from 'react'
import { Button } from './Button'
import { Ic } from './Ic'

interface Props {
  children: ReactNode
  /** Changing this clears a previous error (for example when the route or the selected finding changes). */
  resetKey?: string | number
  /** Shown instead of the children after an error. */
  fallback?: (error: Error, reset: () => void) => ReactNode
  label?: string
}

/** A render fault in one area must not blank the whole app, and must say what happened. */
export class ErrorBoundary extends Component<Props, { error: Error | null }> {
  state = { error: null as Error | null }
  static getDerivedStateFromError(error: Error) {
    return { error }
  }
  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error(`[ui] ${this.props.label ?? 'view'} failed:`, error, info.componentStack)
  }
  componentDidUpdate(prev: Props) {
    if (this.state.error && prev.resetKey !== this.props.resetKey) this.setState({ error: null })
  }
  reset = () => this.setState({ error: null })
  render() {
    const { error } = this.state
    if (!error) return this.props.children
    if (this.props.fallback) return this.props.fallback(error, this.reset)
    return (
      <div className="empty" role="alert">
        <Ic as={TriangleAlert} size={32} className="empty__icon" />
        <h2 className="empty__title">Something went wrong</h2>
        <p>{this.props.label ?? 'This view'} could not be displayed. Your scans and their results are not affected.</p>
        <p className="mono faint">{error.message}</p>
        <Button onClick={this.reset}>Try again</Button>
      </div>
    )
  }
}
