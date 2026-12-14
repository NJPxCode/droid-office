import { SavedSwitch, type SwitchState } from './saved-switch.js';
export class WebCompanion extends SavedSwitch {
  constructor(dataDir: string, onState: (state: SwitchState) => void = () => {}) {
    super(dataDir, 'web-companion.json', true, onState);
  }
}
