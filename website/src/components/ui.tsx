import { Film } from 'lucide-react';
import * as m from 'motion/react-m';
import { type ButtonHTMLAttributes, type CSSProperties, type HTMLAttributes, type ReactNode, useEffect, useRef } from 'react';
import type { VideoClip } from '../data/content';
import { FACTORY_LOGO_PATH, FACTORY_LOGO_VIEWBOX } from '../svg/factory-logo';
const badgeColors = { neutral: 'var(--text-dim)', accent: 'var(--accent)', green: 'var(--green)', amber: 'var(--amber)', red: 'var(--red)' };
const btnVariants = {
  primary: 'bg-[#eeeeee] border-[#eeeeee] text-[#020202] font-semibold hover:enabled:bg-white hover:enabled:border-white hover:enabled:text-[#020202] active:enabled:bg-[#8c8c8c]',
  ghost: 'bg-transparent border-transparent text-[#8c8c8c] hover:enabled:text-[#ef6f2e]',
};
export const openExternal = (url: string) => () => window.open(url, '_blank', 'noopener');
export function Badge({ tone = 'neutral', className = '', style, ...props }: HTMLAttributes<HTMLSpanElement> & { tone?: keyof typeof badgeColors }) {
  const color = badgeColors[tone];
  return (
    <span
      className={`inline-flex h-5 items-center gap-1 whitespace-nowrap rounded-[3px] px-2 font-heading text-[10px] font-semibold uppercase tracking-[0.08em] ${className}`}
      style={{ color, background: `color-mix(in srgb, ${color} 14%, transparent)`, ...style }}
      {...props}
    />
  );
}
export const BadgeDot = ({ spinning = false }: { spinning?: boolean }) => <span aria-hidden="true" className={`h-1.5 w-1.5 flex-none rounded-full bg-current ${spinning ? 'animate-pulse' : ''}`} />;
export function Button({ variant, size, className = '', type = 'button', ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: keyof typeof btnVariants; size?: 'sm' }) {
  const cls = [
    'inline-flex shrink-0 items-center justify-center gap-2 rounded-[3px] border border-solid font-heading font-medium uppercase tracking-[0.08em] whitespace-nowrap transition-colors duration-120 disabled:opacity-40',
    size === 'sm' ? 'h-[28px] px-3 text-[10px]' : 'h-[34px] px-4 text-[11px]',
    variant ? btnVariants[variant] : 'border-line-strong bg-bg-raised text-text hover:enabled:border-accent hover:enabled:text-accent-bright',
    className,
  ].join(' ');
  return <button type={type} className={cls} {...props} />;
}
export const Eyebrow = ({ index, className = '', children, ...props }: HTMLAttributes<HTMLParagraphElement> & { index?: string }) => (
  <p className={`inline-flex items-baseline gap-2 font-heading text-[10px] font-semibold uppercase tracking-[0.16em] text-text-dim ${className}`} {...props}>
    {index && <span className="text-accent">{index}</span>}
    {children}
  </p>
);
export const Logo = ({ size = 16, className, style, label }: { size?: number; className?: string; style?: CSSProperties; label?: string }) => (
  <svg aria-hidden={label ? undefined : true} className={className} fill="none" height={size} style={style} viewBox={FACTORY_LOGO_VIEWBOX} width={size} xmlns="http://www.w3.org/2000/svg">
    <title>{label ?? 'Droid Office'}</title>
    <path d={FACTORY_LOGO_PATH} fill="currentColor" />
  </svg>
);
export const Reveal = ({ children, className, delay = 0 }: { children: ReactNode; className?: string; delay?: number }) => (
  <m.div className={className} initial={{ opacity: 0, y: 6 }} whileInView={{ opacity: 1, y: 0 }} viewport={{ once: true, margin: '-60px' }} transition={{ duration: 0.3, ease: [0.4, 0, 0.2, 1], delay }}>
    {children}
  </m.div>
);
export const SectionHeader = ({ id, index, label, title, lede }: { id?: string; index: string; label: string; title: string; lede?: string }) => (
  <div className="max-w-[720px]">
    <Eyebrow index={index}>{label}</Eyebrow>
    <h2 id={id} className="mt-4 font-body text-[34px] font-medium leading-[1.08] tracking-tight text-text md:text-[48px]">
      {title}
    </h2>
    {lede && <p className="mt-4 text-[17px] leading-[1.6] text-text-dim">{lede}</p>}
  </div>
);
export function VideoFrame({ video, size = 'md', controls = false }: { video: VideoClip; size?: 'md' | 'lg'; controls?: boolean }) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el || controls) return;
    const io = new IntersectionObserver(([e]) => (e.isIntersecting ? el.play().catch(() => {}) : el.pause()), { threshold: 0.25 });
    return io.observe(el), () => io.disconnect();
  }, [controls]);
  const corners = ['left-1.5 top-1.5 border-l border-t', 'right-1.5 top-1.5 border-r border-t', 'bottom-1.5 left-1.5 border-b border-l', 'bottom-1.5 right-1.5 border-b border-r'];
  return (
    <figure className="relative flex w-full flex-col overflow-hidden rounded-[6px] border border-line bg-bg-panel">
      {corners.map((c) => (
        <span key={c} className={`pointer-events-none absolute z-10 h-2.5 w-2.5 border-accent ${c}`} aria-hidden />
      ))}
      <div className="flex items-center justify-between gap-4 border-b border-line px-4 py-2.5 font-heading text-[10px] uppercase tracking-[0.12em] text-text-dim">
        <figcaption className={`flex min-w-0 items-center gap-2 ${size === 'lg' ? 'md:text-[11px]' : ''}`}>
          <Film size={12} className="shrink-0" aria-hidden />
          <span className="truncate">{video.title}</span>
        </figcaption>
        <span className="shrink-0 tabular-nums">{video.duration}</span>
      </div>
      <video
        ref={ref}
        className="block aspect-video w-full bg-bg-void object-cover"
        src={video.src}
        poster={video.poster}
        muted={!controls}
        loop={!controls}
        playsInline
        controls={controls}
        preload={controls ? 'none' : 'metadata'}
        aria-label={video.title}
      />
    </figure>
  );
}
