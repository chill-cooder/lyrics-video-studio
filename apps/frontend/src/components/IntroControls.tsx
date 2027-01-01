"use client";
import { INTRO_DURATIONS, type IntroDuration } from '../lib/introSettings';
import { Button } from './ui/button';
import { Segmented } from './ui/segmented';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from './ui/card';
export default function IntroControls({ duration, onChange, onReplay, canReplay }: {
  duration: IntroDuration; onChange: (duration: IntroDuration) => void; onReplay: () => void; canReplay: boolean;
}) {
  return <Card>
    <CardHeader><CardTitle>Artwork intro</CardTitle>
      <CardDescription>Your cover ripples into the background before the lyrics start.</CardDescription>
    </CardHeader>
    <CardContent className="space-y-3">
      <p className="text-sm font-medium text-fg">Transition length</p>
      <Segmented aria-label="Intro transition length" value={String(duration)}
        onValueChange={value => onChange(Number(value) as IntroDuration)}
        options={INTRO_DURATIONS.map(seconds => ({ value: String(seconds), label: `${seconds} seconds` }))} />
      <Button type="button" variant="outline" onClick={onReplay} disabled={!canReplay}>Replay intro</Button>
    </CardContent>
  </Card>;
}
