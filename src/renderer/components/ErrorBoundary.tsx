import { Component, type ReactNode } from 'react'
import { AlertTriangle } from 'lucide-react'
import { Button } from '@/components/ui/button'

interface State {
  failed: boolean
}

/** Si una pantalla falla, se muestra un mensaje claro en vez de una ventana en blanco. */
export class ErrorBoundary extends Component<{ children: ReactNode }, State> {
  override state: State = { failed: false }

  static getDerivedStateFromError(): State {
    return { failed: true }
  }

  override componentDidCatch(error: unknown): void {
    console.error(error)
  }

  override render() {
    if (!this.state.failed) return this.props.children
    return (
      <div className="flex h-screen flex-col items-center justify-center gap-4 p-8 text-center">
        <AlertTriangle className="size-12 text-warning" />
        <h2 className="text-2xl font-semibold">Algo no salió bien en esta pantalla</h2>
        <p className="max-w-md text-muted-foreground">
          Sus datos están a salvo. Presione el botón para volver a cargar la pantalla.
        </p>
        <Button size="lg" onClick={() => window.location.reload()}>
          Volver a cargar
        </Button>
      </div>
    )
  }
}
