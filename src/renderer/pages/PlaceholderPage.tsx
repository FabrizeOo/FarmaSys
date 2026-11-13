import { Construction } from 'lucide-react'
import { Card, CardContent } from '@/components/ui/card'

export default function PlaceholderPage({ title }: { title: string }) {
  return (
    <Card className="mx-auto mt-10 max-w-lg">
      <CardContent className="flex flex-col items-center gap-3 p-10 text-center">
        <Construction className="size-10 text-muted-foreground" />
        <h2 className="text-xl font-semibold">{title}</h2>
        <p className="text-muted-foreground">Esta sección estará disponible en una próxima versión.</p>
      </CardContent>
    </Card>
  )
}
