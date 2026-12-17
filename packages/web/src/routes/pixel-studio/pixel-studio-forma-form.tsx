import { useState, type FormEvent } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { createPixelJob } from '@/api/client'
import { queryKeys } from '@/api/queries'
import { Button } from '@/components/ui/button'
import { toast } from '@/components/ui/toaster'
import { GEN_TOOL_LABEL, type GenTool } from './pixel-studio-model'

// Author: Skorowid. Editable source stays with the exported model for reproducible production.
export function FormaForm({ onTool, onStarted }: { onTool: (tool: GenTool) => void; onStarted: (id: string) => void }) {
  const [description, setDescription] = useState('Rekwizyt 3D')
  const [code, setCode] = useState('body = box(2, 1, 1)\ncap = box(2.2, 1.2, 0.15) | translate(0, 0, 0.6)')
  const query = useQueryClient()
  const start = useMutation({ mutationFn: () => createPixelJob({ tool: 'forma', description, code, size: 512, view: 'iso' }),
    onSuccess: (r) => { void query.invalidateQueries({queryKey:queryKeys.pixelStudio.jobs()}); onStarted(r.jobId) },
    onError: (e: Error) => toast(e.message, {tone:'danger'}) })
  const submit = (e: FormEvent) => { e.preventDefault(); if (!start.isPending) start.mutate() }
  return <form onSubmit={submit} className="flex max-w-2xl flex-col gap-3">
    <label>Tool<select aria-label="Tool" value="forma" onChange={e=>onTool(e.target.value as GenTool)} className="block w-full rounded border bg-background p-2 outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50">
      {Object.entries(GEN_TOOL_LABEL).map(([id,label])=><option key={id} value={id}>{label}</option>)}
    </select></label>
    <p>Twórz modele rekwizytów i części budynków. Wynik: model GLB, podgląd PNG i zapisany projekt Forma. Model można dalej obrabiać w narzędziu 3D; ten tryb nie tworzy klatek pixel art.</p>
    <label>Nazwa modelu<input aria-label="Nazwa modelu" value={description} onChange={e=>setDescription(e.target.value)} maxLength={200} required className="block w-full rounded border bg-background p-2" /></label>
    <label>Projekt Forma<textarea aria-label="Projekt Forma" value={code} onChange={e=>setCode(e.target.value)} maxLength={32000} required rows={10} spellCheck={false} className="block w-full rounded border bg-background p-2 font-mono" /></label>
    <p className="text-xs text-muted-foreground">Edytuj przykład lub wklej skrypt Forma przygotowany przez agenta. Wymiary podawaj w metrach.</p>
    <Button type="submit" disabled={start.isPending || !description.trim() || !code.trim()}>{start.isPending ? 'Tworzenie modelu…' : 'Utwórz model'}</Button>
  </form>
}
