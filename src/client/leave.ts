let leaving = false;
export const guardLeaving = () =>
  void window.addEventListener('beforeunload', (e) => {
    if (leaving) return;
    void (e.preventDefault(), (e.returnValue = ''));
  });
export const reloadPage = () => void void ((leaving = true), location.reload());
