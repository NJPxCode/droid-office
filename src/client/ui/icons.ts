export { icon, type IconName } from './svg/dom';
export { orchestratorIcon } from './svg/orchestrator-mark';
export const GROKBOT_LOGO = '/icons/grokbot.webp';
export function grokBotLogo(size = 20): HTMLImageElement {
  const img = document.createElement('img');
  return Object.assign(img, { src: GROKBOT_LOGO, alt: '', width: size, height: size, draggable: false, className: 'grokbot-logo' }), img.setAttribute('aria-hidden', 'true'), img;
}
