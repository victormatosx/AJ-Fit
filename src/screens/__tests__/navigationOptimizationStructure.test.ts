import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const shell = readFileSync('src/screens/AppShell.tsx', 'utf8');
const navbar = shell.slice(shell.indexOf('const TabBar = memo('));
const nutrition = readFileSync('src/screens/nutrition/NutritionShell.tsx', 'utf8');

describe('main navigation presentation and gesture contracts', () => {
  it('uses Pressable feedback independently from confirmed selection', () => {
    expect(navbar).toContain('style={({ pressed }) => ({');
    expect(navbar).toContain("backgroundColor: active || pressed ? theme.navigation.activeBackground : 'transparent'");
    expect(navbar).toContain('accessibilityState={{ selected: active }}');
    expect(navbar).toContain('onPress={() => setTab(it.id)}');
    const observers = navbar.slice(navbar.indexOf('onPressIn='), navbar.indexOf('onPress={()'));
    expect(observers).not.toContain('setTab('); // cancel/release cannot accidentally navigate
    expect(shell).not.toContain('startTransition('); // confirmed tab selection stays urgent
  });
  it('keeps stable callbacks pointed at their original destinations and authority boundaries', () => {
    for (const action of [
      "openProfile: () => setTab('profile')", "openProgress: () => setTab('progress')",
      'openAssessment: () => setShowAssessment(true)', 'openSecurity: () => setShowSecurity(true)',
      'closeSecurity: () => setShowSecurity(false)', 'openDeleteAccount: () => setShowDeleteAccount(true)',
      'openConnectedApps: () => setShowConnectedApps(true)', 'closeConnectedApps: () => setShowConnectedApps(false)',
      'openSubscriptionCenter: () => setShowSubscriptionCenter(true)',
      "openHomeCases: () => setSupportRoute({ name: 'cases', origin: 'home' })",
      "openHelpCases: () => setSupportRoute({ name: 'cases', origin: 'help' })",
      'renewSubscription: () => { setShowSubscriptionCenter(false); setShowPremium(true); }',
    ]) expect(shell).toContain(action);
    expect(shell).toContain('onStart={requestStartWorkout}');
    expect(shell).toContain('showChangePassword && canChangePassword');
  });
  it('does not replace valid plan content with the prescription revalidation loader', () => {
    expect(shell).toContain("loading={prescriptionLoading && prescription.status !== 'SUCCESS'}");
    expect(shell).toContain('scheduleResolution={schedule.resolution}');
    expect(shell).toContain('todayStatus={homeInitialReadiness.today}');
  });
  it('retains nutrition presentation only within its owner identity and leaves snapshots authoritative', () => {
    expect(nutrition).toContain('presentationOwner.uid !== uid');
    expect(nutrition).toContain('presentationOwner.uid === uid && presentationOwner.ready');
    expect(nutrition).toContain('if (!uid || (!hasUsablePresentation && !initialSourcesReady))');
    expect(nutrition).toContain('if (baseError && !hasUsablePresentation)');
    expect(nutrition).toContain('setPlan(next); setPlanLoaded(true)');
    expect(nutrition).toContain('generationEnabled === true'); // unresolved gates fail closed
  });
});
