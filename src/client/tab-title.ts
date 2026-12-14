export function officeTitle(name: string | undefined, waiting: number, background: boolean): string {
  const base = `${name ? `${name} · ` : ''}Droid Office`;
  return !background || waiting < 1 ? base : `(${waiting}) ${base}`;
}
