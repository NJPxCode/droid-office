import { action, useCard, useCardState } from './whiteboard';

export function App() {
  const card = useCard();
  const [count, setCount] = useCardState<number>('count');
  const [approved] = useCardState<number>('actions.looks-good.data.clicks');
  const clicks = count ?? 0;

  return (
    <main className="app">
      <header className="app-head">
        <span className="wb-eyebrow">Shared counter</span>
        <h1 data-wb-id="title">{card?.title || document.title}</h1>
      </header>
      <section className="counter" data-wb-id="counter" aria-label="Counter">
        <button type="button" className="wb-btn" aria-label="Decrease count" disabled={!clicks} onClick={() => setCount(clicks - 1)}>
          −
        </button>
        <output aria-label="Saved count">{clicks}</output>
        <button type="button" className="wb-btn" aria-label="Increase count" onClick={() => setCount(clicks + 1)}>
          +
        </button>
      </section>
      <footer className="app-row" data-wb-id="actions">
        <button type="button" className="wb-btn" disabled={!clicks} onClick={() => setCount(0)}>
          Reset
        </button>
        <button type="button" className="wb-btn primary" disabled={approved === clicks} onClick={() => action('looks-good', { clicks })}>
          {approved === clicks ? '✓ Recorded' : 'Looks good'}
        </button>
      </footer>
    </main>
  );
}
