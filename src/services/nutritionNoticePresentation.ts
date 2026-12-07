/** Layout alone is not delivery: wait for the entrance and message to finish. */
export function createNutritionNoticePresentation(dependencies: {
  schedule: (callback: () => void) => number;
  cancel: (id: number) => void;
  isCurrent: () => boolean;
  markSeen: () => Promise<void>;
}) {
  let disposed = false;
  let presented = false;
  let laidOut = false;
  let contentPresented = false;
  let frame: number | null = null;
  const acknowledge = () => {
    if (disposed || presented || !laidOut || !dependencies.isCurrent()) return;
    presented = true;
    void dependencies.markSeen().catch(() => { presented = false; });
  };
  const schedule = () => {
    if (disposed || presented || !laidOut || !contentPresented || frame != null) return;
    frame = dependencies.schedule(() => {
      frame = null;
      acknowledge();
    });
  };
  return {
    onLayout() {
      laidOut = true;
      schedule();
    },
    onPresented() { contentPresented = true; schedule(); },
    // An explicit open/dismiss is evidence of presentation, even mid-typing.
    // Persist before the action removes this notice and cancels its frame.
    onInteraction: acknowledge,
    dispose() { disposed = true; if (frame != null) dependencies.cancel(frame); },
  };
}
