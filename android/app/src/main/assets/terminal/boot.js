import('./terminal.js').then((page) => page.start()).catch(() => window.OfficeBridge.post('{"t":"unavailable"}'));
