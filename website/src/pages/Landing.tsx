import { ArrowRight, Check, Cloud, Columns3, Copy, Download, Eye, Factory, Gamepad2, GitFork, GitMerge, KeyRound, Laptop, LayoutGrid, type LucideIcon, Network, Sparkles, SquareKanban, X } from 'lucide-react';
import { AnimatePresence } from 'motion/react';
import * as m from 'motion/react-m';
import type React from 'react';
import { useState } from 'react';
import { Badge, BadgeDot, Button, Eyebrow, Logo, openExternal, Reveal, SectionHeader, VideoFrame } from '../components/ui';
import {
  DROID_CLI_URL,
  demoReel,
  devCommands,
  funThings,
  GITHUB_URL,
  hookSignals,
  images,
  macSteps,
  navLinks,
  officeTools,
  pillars,
  playVideo,
  pocketSteps,
  RELEASES_URL,
  requirements,
  runsOn,
  stats,
  todoDemo,
  tourChapters,
  UPSTREAM_URL,
  whyPoints,
} from '../data/content';
const PLAY_ICONS: Record<string, LucideIcon> = { fun: Gamepad2, spatial: Eye, glance: LayoutGrid };
const RUN_ICONS: Record<string, LucideIcon> = { local: Laptop, cloud: Cloud, tailnet: Network };
const WHY_ICONS: Record<string, LucideIcon> = { droid: Sparkles, gitlab: GitMerge, jira: SquareKanban, factory: Factory, companion: Columns3, plans: KeyRound };
const PRIMARY_CLS = 'text-[#020202]! hover:bg-white! hover:text-[#020202]!';
const callouts = [
  { label: 'desk 04 · auth refactor', color: 'var(--accent)', left: '47%', top: '22%' },
  { label: 'desk 09 · reviewing !231', color: 'var(--accent)', left: '63%', top: '41%' },
  { label: 'desk 12 · shipped', color: 'var(--green)', left: '41%', top: '58%' },
];
const phones = [
  { src: images.phoneHome, alt: 'The Android app listing the office’s workers by floor', label: 'Workers' },
  { src: images.phoneThread, alt: 'A worker’s Thread on the phone: the prompt, a folded activity line and its Markdown reply, with a composer under it', label: 'Thread' },
  { src: images.phoneHire, alt: 'The full-screen hire form: Droid or Shell, a task, the model, reasoning effort, where it runs and its own worktree', label: 'Hire' },
  { src: images.phoneNotification, alt: 'Phone notifications that a worker is done and another needs you, with a reply box', label: 'Notifications' },
];
function TourSection() {
  const [activeId, setActiveId] = useState<string>(tourChapters[0].id);
  const active = tourChapters.find((c) => c.id === activeId) ?? tourChapters[0];
  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const step = e.key === 'ArrowDown' || e.key === 'ArrowRight' ? 1 : e.key === 'ArrowUp' || e.key === 'ArrowLeft' ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const next = tourChapters[(tourChapters.findIndex((c) => c.id === activeId) + step + tourChapters.length) % tourChapters.length];
    void (setActiveId(next.id), document.getElementById(`tab-${next.id}`)?.focus());
  };
  return (
    <section id="tour" className="scroll-mt-14 border-b border-line" aria-labelledby="tour-title">
      <div className="mx-auto max-w-[1240px] px-6 py-24">
        <Reveal>
          <SectionHeader id="tour-title" index="02" label="Tour" title="Walk the floor." lede="Everything you’d do across a dozen terminals, done by walking around a room." />
        </Reveal>
        <div className="mt-14 grid gap-6 lg:grid-cols-[360px_1fr]">
          <div role="tablist" aria-orientation="vertical" aria-label="Tour chapters" onKeyDown={onKeyDown} className="flex flex-col">
            {tourChapters.map((ch) => {
              const selected = ch.id === activeId;
              return (
                <button
                  key={ch.id}
                  id={`tab-${ch.id}`}
                  role="tab"
                  type="button"
                  aria-selected={selected}
                  aria-controls="tour-panel"
                  tabIndex={selected ? 0 : -1}
                  onClick={() => setActiveId(ch.id)}
                  className={`group relative border-t border-line py-4 pl-5 pr-3 text-left transition-colors duration-120 last:border-b ${selected ? 'bg-bg-panel' : 'hover:bg-bg-panel'}`}
                >
                  <span className={`absolute left-0 top-0 h-full w-px transition-colors duration-120 ${selected ? 'bg-accent' : 'bg-transparent'}`} aria-hidden />
                  <span className="flex items-baseline gap-3">
                    <span className="font-heading text-[11px] tabular-nums text-accent">{ch.index}</span>
                    <span className={`font-body text-[17px] font-medium tracking-[-0.01em] transition-colors duration-120 ${selected ? 'text-text' : 'text-text-dim group-hover:text-text'}`}>{ch.title}</span>
                  </span>
                  <AnimatePresence initial={false}>
                    {selected && (
                      <m.p
                        initial={{ height: 0, opacity: 0 }}
                        animate={{ height: 'auto', opacity: 1 }}
                        exit={{ height: 0, opacity: 0 }}
                        transition={{ duration: 0.15, ease: [0.4, 0, 0.2, 1] }}
                        className="overflow-hidden pl-[30px] text-[14px] leading-[1.55] text-text-dim"
                      >
                        <span className="block pt-2">{ch.summary}</span>
                      </m.p>
                    )}
                  </AnimatePresence>
                </button>
              );
            })}
          </div>
          <div id="tour-panel" role="tabpanel" aria-labelledby={`tab-${active.id}`} className="lg:sticky lg:top-20 lg:self-start">
            <AnimatePresence mode="wait">
              <m.div key={active.id} initial={{ opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} transition={{ duration: 0.15, ease: [0.4, 0, 0.2, 1] }}>
                <VideoFrame video={active.video} size="lg" />
              </m.div>
            </AnimatePresence>
          </div>
        </div>
      </div>
    </section>
  );
}
function InstallSection() {
  const [copy, setCopy] = useState<'idle' | 'copied' | 'error'>('idle');
  const onCopy = async () => {
    try {
      void (await navigator.clipboard.writeText(devCommands), setCopy('copied'));
    } catch {
      setCopy('error');
    }
    window.setTimeout(() => setCopy('idle'), 1800);
  };
  return (
    <section id="install" className="scroll-mt-14 border-b border-line" aria-labelledby="install-title">
      <div className="mx-auto max-w-[1240px] px-6 py-24">
        <Reveal>
          <SectionHeader id="install-title" index="07" label="Install" title="Get started in a minute." />
        </Reveal>
        <div className="mt-14 grid gap-4 lg:grid-cols-2">
          <Reveal className="flex flex-col rounded-[6px] border border-line bg-bg-panel">
            <div className="flex items-center justify-between border-b border-line px-6 py-4">
              <h3 className="font-body text-[18px] font-medium text-text">Mac app</h3>
              <Badge tone="green">Supported</Badge>
            </div>
            <div className="flex flex-1 flex-col p-6">
              <ol className="space-y-3">
                {macSteps.map((s, i) => (
                  <li key={s} className="flex gap-4 text-[15px] leading-[1.55] text-text-dim">
                    <span className="font-heading text-[11px] tabular-nums leading-[2] text-accent">{String(i + 1).padStart(2, '0')}</span>
                    <span>{s}</span>
                  </li>
                ))}
              </ol>
              <div className="mt-8 rounded-[4px] border border-line">
                <p className="border-b border-line px-4 py-2.5 font-heading text-[10px] font-semibold uppercase tracking-[0.16em] text-text-dim">You need</p>
                <ul className="divide-y divide-line-faint">
                  {requirements.map(([name, note]) => (
                    <li key={name} className="flex items-center justify-between gap-4 px-4 py-2.5">
                      <span className="font-heading text-[12px] text-text">{name}</span>
                      <span className="text-[13px] text-text-dim">{note}</span>
                    </li>
                  ))}
                </ul>
              </div>
              <div className="mt-auto flex flex-wrap items-center gap-3 pt-8">
                <Button variant="primary" className={PRIMARY_CLS} onClick={openExternal(RELEASES_URL)}>
                  <Download size={14} aria-hidden />
                  Download .dmg
                </Button>
                <Button variant="ghost" onClick={openExternal(DROID_CLI_URL)}>
                  Get the Droid CLI
                </Button>
              </div>
              <p className="mt-3 font-heading text-[10px] uppercase tracking-widest text-text-dim">Any Apple M-series Mac · the only supported production install</p>
            </div>
          </Reveal>
          <Reveal delay={0.08} className="flex flex-col rounded-[6px] border border-line bg-bg-panel">
            <div className="flex items-center justify-between border-b border-line px-6 py-4">
              <h3 className="font-body text-[18px] font-medium text-text">From source</h3>
              <Badge tone="neutral">Developers</Badge>
            </div>
            <div className="flex flex-1 flex-col p-6">
              <p className="text-[15px] leading-[1.55] text-text-dim">Run, modify or experiment with the code. Needs Node.js 20+ and the same tools as the Mac app.</p>
              <div className="relative mt-6">
                <pre className="m-0 select-text whitespace-pre-wrap wrap-break-word rounded-[3px] bg-bg-void p-5 font-heading text-[13px] leading-[1.8] text-text">{devCommands}</pre>
                <div className="absolute right-2 top-2">
                  <Button size="sm" variant="ghost" onClick={onCopy} aria-label="Copy commands">
                    {copy === 'copied' ? <Check size={12} aria-hidden /> : copy === 'error' ? <X size={12} aria-hidden /> : <Copy size={12} aria-hidden />}
                    {copy === 'copied' ? 'Copied' : copy === 'error' ? 'Failed' : 'Copy'}
                  </Button>
                </div>
              </div>
              <p className="mt-4 text-[14px] text-text-dim">
                Then open <span className="selectable font-heading text-[13px] text-text">http://localhost:5173</span>.
              </p>
              <p className="mt-auto pt-8 text-[13px] text-text-dim">A developer checkout, not a production install. No command-line installers or standalone server releases.</p>
            </div>
          </Reveal>
        </div>
      </div>
    </section>
  );
}
export function Landing() {
  return (
    <div className="min-h-full w-full bg-bg-void font-body text-text">
      <header className="sticky top-0 z-50 border-b border-line bg-bg-void">
        <div className="mx-auto flex h-14 max-w-[1240px] items-center justify-between gap-4 px-6">
          <a href="#top" className="flex items-center gap-2.5 text-text" aria-label="Droid Office home">
            <Logo size={18} />
            <span className="font-heading text-[12px] font-semibold uppercase tracking-widest">Droid Office</span>
          </a>
          <nav aria-label="Sections" className="hidden items-center gap-1 md:flex">
            {navLinks.map(([href, label]) => (
              <a key={href} href={href} className="rounded-[3px] px-3 py-1.5 font-heading text-[11px] uppercase tracking-[0.08em] text-text-dim transition-colors duration-120 hover:text-accent-bright">
                {label}
              </a>
            ))}
          </nav>
          <div className="flex items-center gap-2">
            <Button variant="ghost" size="sm" onClick={openExternal(GITHUB_URL)}>
              <GitFork size={13} aria-hidden />
              <span className="hidden sm:inline">GitHub</span>
            </Button>
            <Button variant="primary" size="sm" className={PRIMARY_CLS} onClick={openExternal(RELEASES_URL)}>
              <Download size={13} aria-hidden />
              Download
            </Button>
          </div>
        </div>
      </header>
      <main>
        <section id="top" className="border-b border-line" aria-labelledby="hero-title">
          <div className="mx-auto max-w-[1240px] px-6 pb-14 pt-16 md:pb-16 md:pt-24">
            <m.div initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.3, ease: [0.4, 0, 0.2, 1] }}>
              <div className="mb-8 flex flex-wrap items-center gap-3">
                <Badge tone="accent">
                  <BadgeDot spinning />
                  Built for Factory Droid
                </Badge>
                <span className="font-heading text-[11px] uppercase tracking-[0.08em] text-text-dim">Mac app · web and Android companions · MIT</span>
              </div>
              <div className="grid items-end gap-10 lg:grid-cols-[1.4fr_1fr]">
                <h1 id="hero-title" className="font-body text-[46px] font-medium leading-[1.02] tracking-[-0.035em] text-text md:text-[80px]">
                  Your AI agents
                  <br />
                  deserve a desk<span className="text-accent">.</span>
                </h1>
                <div className="lg:pb-3">
                  <p className="text-[17px] leading-[1.6] text-text-dim md:text-[18px]">
                    Run a whole team of Droid agents from a 3D office. Hire them at desks, hand them work off the wall and step into their live terminals. The most fun way to work with many agents at once.
                  </p>
                  <div className="mt-7 flex flex-wrap items-center gap-3">
                    <Button variant="primary" className={PRIMARY_CLS} onClick={openExternal(RELEASES_URL)}>
                      <Download size={14} aria-hidden />
                      Download for Mac
                    </Button>
                    <Button onClick={() => document.getElementById('tour')?.scrollIntoView({ behavior: 'smooth' })}>
                      Take the tour
                      <ArrowRight size={14} aria-hidden />
                    </Button>
                  </div>
                  <p className="mt-4 font-heading text-[10px] uppercase tracking-widest text-text-dim">Any Apple M-series Mac · self-updating · no Node required</p>
                </div>
              </div>
            </m.div>
          </div>
          <m.div className="mx-auto max-w-[1400px] px-4 pb-20 md:px-6" initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.3, delay: 0.15, ease: [0.4, 0, 0.2, 1] }}>
            <div className="overflow-hidden rounded-[6px] border border-line bg-bg-panel">
              <div className="flex h-10 items-center justify-between gap-4 border-b border-line px-4 font-heading text-[10px] uppercase tracking-widest">
                <div className="flex items-center gap-3 text-text-dim">
                  <span className="flex gap-1.5" aria-hidden>
                    {[0, 1, 2].map((i) => (
                      <span key={i} className="h-2 w-2 rounded-full border border-line-strong" />
                    ))}
                  </span>
                  <span className="hidden sm:inline">Droid Office</span>
                  <span className="text-text-faint" aria-hidden>
                    /
                  </span>
                  <span className="text-text">floor 3 · web-app</span>
                </div>
                <ul className="flex items-center gap-4" aria-label="Worker status">
                  {[
                    ['working', 6, 'var(--accent)'],
                    ['shipped', 3, 'var(--green)'],
                  ].map(([l, v, c]) => (
                    <li key={String(l)} className="flex items-center gap-1.5 text-text-dim">
                      <span className="h-1.5 w-1.5 rounded-full" style={{ background: String(c) }} aria-hidden />
                      <span className="tabular-nums text-text">{v}</span>
                      <span className="hidden md:inline">{l}</span>
                    </li>
                  ))}
                  <li className="hidden rounded-[3px] border border-line px-1.5 py-0.5 text-text-dim lg:block">⌘K</li>
                </ul>
              </div>
              <div className="relative">
                <img
                  src={images.hero}
                  alt="A cutaway of the office building at night: five floors of desks with AI workers at glowing terminals, a glass elevator on the side and a rooftop"
                  className="block aspect-3/2 w-full object-cover"
                />
                {callouts.map((c, i) => (
                  <m.span
                    key={c.label}
                    className="absolute hidden items-center gap-1.5 rounded-[3px] border bg-bg-void px-2 py-1 font-heading text-[10px] font-semibold uppercase tracking-[0.08em] text-text md:flex"
                    style={{ left: c.left, top: c.top, borderColor: c.color }}
                    initial={{ opacity: 0, y: 4 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ duration: 0.3, delay: 0.6 + i * 0.25, ease: [0.4, 0, 0.2, 1] }}
                  >
                    <span className="h-1.5 w-1.5 rounded-full" style={{ background: c.color }} aria-hidden />
                    {c.label}
                  </m.span>
                ))}
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line px-4 py-2.5 font-heading text-[10px] uppercase tracking-widest text-text-dim">
                <span>Five floors, one per project</span>
                <span className="hidden sm:inline">Elevator · ladder · rooftop</span>
              </div>
            </div>
          </m.div>
        </section>
        <section className="border-b border-line" aria-label="Demo reel">
          <div className="mx-auto max-w-[1240px] px-6 py-20">
            <Reveal>
              <div className="mb-6 flex flex-wrap items-baseline justify-between gap-3">
                <Eyebrow index="00">The reel</Eyebrow>
                <span className="font-heading text-[10px] uppercase tracking-widest text-text-dim">Full walkthrough · {demoReel.duration}</span>
              </div>
              <VideoFrame video={demoReel} size="lg" controls />
            </Reveal>
          </div>
        </section>
        <section id="play" className="scroll-mt-14 border-b border-line" aria-labelledby="play-title">
          <div className="mx-auto max-w-[1240px] px-6 py-24">
            <Reveal>
              <SectionHeader
                id="play-title"
                index="01"
                label="Why 3D"
                title="Work you can walk around in."
                lede="Droid Office isn’t another terminal multiplexer. It’s a place. Your agents sit at desks in a 3D office and you run the team by walking the floor. It’s great for visual thinkers, and it’s a lot of fun."
              />
            </Reveal>
            <div className="mt-14 grid gap-px overflow-hidden rounded-[6px] border border-line bg-line md:grid-cols-3">
              {pillars.map((p, i) => {
                const Icon = PLAY_ICONS[p.id] ?? Gamepad2;
                return (
                  <Reveal key={p.id} delay={i * 0.06} className="bg-bg-panel p-7">
                    <span className="flex h-9 w-9 items-center justify-center rounded-[4px] border border-line-strong bg-bg-raised text-accent">
                      <Icon size={16} aria-hidden />
                    </span>
                    <h3 className="mt-6 font-body text-[20px] font-medium tracking-[-0.01em] text-text">{p.title}</h3>
                    <p className="mt-2 text-[15px] leading-[1.6] text-text-dim">{p.body}</p>
                  </Reveal>
                );
              })}
            </div>
            <div className="mt-4 grid gap-4 lg:grid-cols-[1.35fr_1fr]">
              <Reveal className="overflow-hidden rounded-[6px] border border-line bg-bg-panel">
                <img src={images.desk} alt="A robot worker at its desk with a green terminal, confetti bursting because it just finished" className="block aspect-16/10 h-full w-full object-cover" />
              </Reveal>
              <Reveal delay={0.08} className="flex flex-col rounded-[6px] border border-line bg-bg-panel">
                <div className="border-b border-line px-5 py-4">
                  <p className="font-heading text-[10px] font-semibold uppercase tracking-[0.16em] text-text-dim">A place worth being in</p>
                  <p className="mt-1.5 text-[14px] leading-[1.55] text-text-dim">The details that make you want to keep the office open all day.</p>
                </div>
                <ul className="flex-1 divide-y divide-line-faint">
                  {funThings.map(([n, note]) => (
                    <li key={n} className="flex items-baseline justify-between gap-4 px-5 py-3">
                      <span className="font-heading text-[12px] uppercase tracking-[0.06em] text-text">{n}</span>
                      <span className="text-right text-[13px] text-text-dim">{note}</span>
                    </li>
                  ))}
                </ul>
              </Reveal>
            </div>
            <Reveal className="mt-4">
              <VideoFrame video={playVideo} />
            </Reveal>
          </div>
        </section>
        <TourSection />
        <section id="agents" className="scroll-mt-14 border-b border-line" aria-labelledby="agents-title">
          <div className="mx-auto max-w-[1240px] px-6 py-24">
            <Reveal>
              <SectionHeader id="agents-title" index="03" label="Agents" title="Every worker can lead a team." lede="Hand a big job to an ordinary worker. It can hire subagents at nearby desks, each with its own terminal." />
            </Reveal>
            <div className="mt-14 max-w-[720px]">
              <Reveal>
                <Eyebrow index="03.1">Worker teams</Eyebrow>
                <h3 className="mt-4 font-body text-[28px] font-medium leading-[1.15] tracking-[-0.02em] text-text md:text-[34px]">One job in. Real workers out.</h3>
                <p className="mt-4 text-[16px] leading-[1.6] text-text-dim">
                  An ordinary worker splits the job, hires up to eight subagents to real desks through the Office MCP, and reviews their reports. Subagents do their assigned work and report back; they cannot hire subagents of their own.
                </p>
                <dl className="mt-8 grid grid-cols-2 gap-px overflow-hidden rounded-[6px] border border-line bg-line">
                  {[
                    ['Default', '4'],
                    ['Max subagents', '8'],
                  ].map(([k, v]) => (
                    <div key={k} className="bg-bg-panel p-4">
                      <dt className="font-heading text-[10px] uppercase tracking-widest text-text-dim">{k}</dt>
                      <dd className="mt-1 font-heading text-[24px] tabular-nums text-text">{v}</dd>
                    </div>
                  ))}
                </dl>
              </Reveal>
            </div>
          </div>
        </section>
        <section id="workers" className="scroll-mt-14 border-b border-line" aria-labelledby="workers-title">
          <div className="mx-auto max-w-[1240px] px-6 py-24">
            <Reveal>
              <SectionHeader
                id="workers-title"
                index="04"
                label="Workers"
                title="Every worker, wherever it runs."
                lede="A desk on this Mac, a Factory computer or a bot on your tailnet. They all sit in the same office, and you can see what each one is doing from across the room."
              />
            </Reveal>
            <div className="mt-14 grid gap-px overflow-hidden rounded-[6px] border border-line bg-line md:grid-cols-3">
              {runsOn.map((p, i) => {
                const Icon = RUN_ICONS[p.id] ?? Laptop;
                return (
                  <Reveal key={p.id} delay={i * 0.05} className="flex flex-col bg-bg-panel p-6">
                    <div className="flex items-center justify-between">
                      <span className="flex h-9 w-9 items-center justify-center rounded-[4px] border border-line-strong bg-bg-raised text-text">
                        <Icon size={16} aria-hidden />
                      </span>
                      <span className="font-heading text-[10px] uppercase tracking-[0.08em] text-text-dim">{p.tool}</span>
                    </div>
                    <h3 className="mt-6 font-body text-[19px] font-medium tracking-[-0.01em] text-text">{p.name}</h3>
                    <p className="mt-1 font-heading text-[10px] uppercase tracking-widest text-accent">{p.where}</p>
                    <p className="mt-3 text-[14px] leading-[1.55] text-text-dim">{p.body}</p>
                    <ul className="mt-5 space-y-2 border-t border-line pt-4">
                      {p.does.map((d) => (
                        <li key={d} className="flex items-center gap-2.5 text-[13px] text-text">
                          {' '}
                          <span className="h-px w-3 bg-line-strong" aria-hidden /> {d}{' '}
                        </li>
                      ))}
                    </ul>
                  </Reveal>
                );
              })}
            </div>
            <div className="mt-20 grid gap-10 lg:grid-cols-[1fr_1.2fr] lg:items-start">
              <Reveal>
                <Eyebrow index="04.1">Hooks</Eyebrow>
                <h3 className="mt-4 font-body text-[28px] font-medium leading-[1.15] tracking-[-0.02em] text-text md:text-[34px]">Workers tell you how it’s going.</h3>
                <p className="mt-4 text-[16px] leading-[1.6] text-text-dim">
                  Droid’s own hooks carry each worker’s status, the question it’s waiting on and its todo list straight to the office. A working Droid shows how far through its list it is over its head, in the web companion and on your
                  phone.
                </p>
              </Reveal>
              <Reveal delay={0.08} className="flex flex-col rounded-[6px] border border-line bg-bg-panel">
                <div className="flex items-center justify-between border-b border-line px-4 py-3">
                  <span className="font-heading text-[10px] font-semibold uppercase tracking-[0.16em] text-text-dim">Task card · {todoDemo.desk}</span>
                  <Badge tone="accent">
                    <BadgeDot spinning />
                    working
                  </Badge>
                </div>
                <div className="border-b border-line px-4 py-5">
                  <p className="font-heading text-[11px] uppercase tracking-[0.08em] text-text-dim">{todoDemo.worker}</p>
                  <p className="mt-1 text-[17px] font-medium text-text">{todoDemo.title}</p>
                  <div className="mt-4 flex items-center gap-3">
                    <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-bg-raised" role="progressbar" aria-valuemin={0} aria-valuemax={todoDemo.total} aria-valuenow={todoDemo.done} aria-label="Todo progress">
                      <div className="h-full rounded-full bg-accent" style={{ width: `${(todoDemo.done / todoDemo.total) * 100}%` }} />
                    </div>
                    <span className="font-heading text-[12px] tabular-nums text-text">
                      {todoDemo.done}/{todoDemo.total}
                    </span>
                  </div>
                  <p className="mt-2 text-[13px] text-text-dim">
                    <span className="font-heading text-[11px] uppercase tracking-[0.06em] text-text">Now · </span>
                    {todoDemo.now}
                  </p>
                </div>
                <ul className="divide-y divide-line-faint">
                  {hookSignals.map(([n, note]) => (
                    <li key={n} className="flex items-baseline justify-between gap-4 px-4 py-3">
                      <span className="font-heading text-[12px] uppercase tracking-[0.06em] text-text">{n}</span>
                      <span className="text-right text-[13px] text-text-dim">{note}</span>
                    </li>
                  ))}
                </ul>
              </Reveal>
            </div>
            <div className="mt-20 grid gap-10 lg:grid-cols-[1.2fr_1fr] lg:items-center">
              <Reveal className="order-2 rounded-[6px] border border-line bg-bg-panel lg:order-1">
                <div className="flex items-center justify-between border-b border-line px-4 py-3">
                  <span className="font-heading text-[10px] font-semibold uppercase tracking-[0.16em] text-text-dim">MCP server · droid-office</span>
                  <span className="font-heading text-[10px] uppercase tracking-widest text-text-dim">Streamable HTTP</span>
                </div>
                <ul className="divide-y divide-line-faint">
                  {officeTools.map(([n, note]) => (
                    <li key={n} className="flex items-baseline justify-between gap-4 px-4 py-3">
                      <span className="font-heading text-[12px] text-text">{n}</span>
                      <span className="text-right text-[13px] text-text-dim">{note}</span>
                    </li>
                  ))}
                </ul>
              </Reveal>
              <Reveal delay={0.08} className="order-1 lg:order-2">
                <Eyebrow index="04.2">Office MCP</Eyebrow>
                <h3 className="mt-4 font-body text-[28px] font-medium leading-[1.15] tracking-[-0.02em] text-text md:text-[34px]">One MCP server for the whole office.</h3>
                <p className="mt-4 text-[16px] leading-[1.6] text-text-dim">
                  Workers hire subagents, visit each other and use the Whiteboard through one MCP server, in place of the old office commands and skills. Each worker sees only the tools it may use, and one switch in Settings turns it off.
                </p>
                <dl className="mt-8 grid grid-cols-2 gap-px overflow-hidden rounded-[6px] border border-line bg-line">
                  {[
                    ['Worker tools', '14'],
                    ['Tailnet bot tools', '+4'],
                  ].map(([k, v]) => (
                    <div key={k} className="bg-bg-panel p-4">
                      <dt className="font-heading text-[10px] uppercase tracking-widest text-text-dim">{k}</dt>
                      <dd className="mt-1 font-heading text-[24px] tabular-nums text-text">{v}</dd>
                    </div>
                  ))}
                </dl>
              </Reveal>
            </div>
          </div>
        </section>
        <section id="why" className="scroll-mt-14 border-b border-line" aria-labelledby="why-title">
          <div className="mx-auto max-w-[1240px] px-6 py-24">
            <Reveal>
              <SectionHeader id="why-title" index="05" label="Why Droid Office" title="Built for teams that live in Factory." lede="It started as a fork of agent-office and went its own way: Droid first, GitLab and Jira on the wall." />
            </Reveal>
            <div className="mt-14 grid gap-px overflow-hidden rounded-[6px] border border-line bg-line md:grid-cols-2">
              {whyPoints.map((p, i) => {
                const Icon = WHY_ICONS[p.id] ?? Sparkles;
                return (
                  <Reveal key={p.id} delay={i * 0.05} className="bg-bg-panel p-7 md:p-9">
                    <div className="flex items-center gap-3">
                      <Icon size={16} className="text-accent" aria-hidden />
                      <h3 className="font-body text-[20px] font-medium tracking-[-0.01em] text-text">{p.title}</h3>
                    </div>
                    <p className="mt-3 max-w-[48ch] text-[15px] leading-[1.6] text-text-dim">{p.body}</p>
                  </Reveal>
                );
              })}
            </div>
            <dl className="mt-16 grid grid-cols-2 border-t border-line lg:grid-cols-4">
              {stats.map(([val, label], i) => (
                <Reveal key={label} delay={i * 0.05} className={`border-b border-line py-8 pr-4 lg:border-b-0 ${i > 0 ? 'lg:border-l lg:pl-8' : ''} ${i % 2 === 1 ? 'border-l pl-6 lg:pl-8' : ''}`}>
                  <dd className="font-heading text-[40px] font-medium tabular-nums leading-none tracking-[-0.02em] text-text md:text-[52px]">{val}</dd>
                  <dt className="mt-3 font-heading text-[10px] uppercase tracking-[0.12em] text-text-dim">{label}</dt>
                </Reveal>
              ))}
            </dl>
          </div>
        </section>
        <section id="pocket" className="scroll-mt-14 border-b border-line" aria-labelledby="pocket-title">
          <div className="mx-auto grid max-w-[1240px] gap-14 px-6 py-24 lg:grid-cols-[1fr_1.3fr] lg:items-center">
            <Reveal>
              <SectionHeader
                id="pocket-title"
                index="06"
                label="Android"
                title="Your office in your pocket."
                lede="Away from your desk? See every worker on every floor and answer what they ask. Hire new ones on your Mac or a Factory computer, and follow each one in its Thread, pictures included, or its live terminal."
              />
              <ol className="mt-10 border-t border-line">
                {pocketSteps.map(([title, body], i) => (
                  <li key={title} className="flex gap-4 border-b border-line py-4">
                    <span className="font-heading text-[11px] tabular-nums leading-[1.9] text-accent">{String(i + 1).padStart(2, '0')}</span>
                    <div>
                      <p className="text-[15px] font-medium text-text">{title}</p>
                      <p className="mt-0.5 text-[14px] leading-[1.55] text-text-dim">{body}</p>
                    </div>
                  </li>
                ))}
              </ol>
              <p className="mt-4 text-[13px] text-text-dim">A companion to your running office, not a standalone install.</p>
            </Reveal>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 md:gap-4">
              {phones.map((p, i) => (
                <Reveal key={p.label} delay={i * 0.08} className={i % 2 === 1 ? 'sm:-translate-y-6' : ''}>
                  <figure className="overflow-hidden rounded-[8px] border border-line-strong bg-bg-panel">
                    <img src={p.src} alt={p.alt} className="block aspect-9/19 w-full object-cover object-top" />
                    <figcaption className="border-t border-line px-3 py-2 font-heading text-[10px] uppercase tracking-widest text-text-dim">{p.label}</figcaption>
                  </figure>
                </Reveal>
              ))}
            </div>
          </div>
        </section>
        <InstallSection />
      </main>
      <footer>
        <div className="mx-auto max-w-[1240px] px-6 py-24">
          <div className="flex flex-col items-start justify-between gap-8 md:flex-row md:items-end">
            <h2 className="max-w-[16ch] font-body text-[40px] font-medium leading-[1.05] tracking-[-0.03em] text-text md:text-[60px]">
              Give your agents a desk<span className="text-accent">.</span>
            </h2>
            <div className="flex flex-wrap gap-3">
              <Button variant="primary" className={PRIMARY_CLS} onClick={openExternal(RELEASES_URL)}>
                <Download size={14} aria-hidden />
                Download for Mac
              </Button>
              <Button onClick={openExternal(GITHUB_URL)}>
                <GitFork size={14} aria-hidden />
                Star on GitHub
              </Button>
            </div>
          </div>
        </div>
        <div className="border-t border-line">
          <div className="mx-auto flex max-w-[1240px] flex-col gap-3 px-6 py-6 md:flex-row md:items-center md:justify-between">
            <div className="flex items-center gap-2.5 text-text-dim">
              <Logo size={14} />
              <span className="font-heading text-[10px] uppercase tracking-widest">Droid Office · MIT license</span>
            </div>
            <p className="text-[13px] text-text-dim">
              Began as a fork of{' '}
              <a href={UPSTREAM_URL} target="_blank" rel="noopener noreferrer" className="text-text underline decoration-line-strong underline-offset-4 transition-colors duration-120 hover:text-accent-bright">
                AgentSystemLabs/agent-office
              </a>
              , whose authors built the office, desks, terminals and boards.
            </p>
          </div>
        </div>
      </footer>
    </div>
  );
}
