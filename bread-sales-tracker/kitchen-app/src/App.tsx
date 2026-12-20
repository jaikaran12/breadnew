import { useEffect, type ReactElement } from 'react';
import { Toast } from './components/ui';
import { canGoBackInApp, handleBack } from './device';
import { DriversScreen } from './screens/Drivers';
import { EntryScreen } from './screens/Entry';
import { HomeScreen } from './screens/Home';
import { LoginScreen } from './screens/Login';
import { RecordsScreen } from './screens/Records';
import { startApp, useAppState } from './store';

export function App() {
  const s = useAppState();

  useEffect(() => {
    startApp();
  }, []);

  // The phone's Back button acts like the app's Back button.
  useEffect(() => {
    const onPop = () => {
      handleBack();
      if (canGoBackInApp()) window.history.pushState({ breadkitchen: true }, '');
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);
  useEffect(() => {
    if (s.stack.length > 1 && !(window.history.state && window.history.state.breadkitchen)) {
      window.history.pushState({ breadkitchen: true }, '');
    }
  }, [s.stack.length]);

  const screen = s.stack[s.stack.length - 1];
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [screen]);
  document.documentElement.lang = s.lang;

  let body: ReactElement;
  if (!s.auth) body = <LoginScreen />;
  else if (screen.name === 'entry') body = <EntryScreen key={`${screen.kind}-${screen.driverId ?? ''}`} kind={screen.kind} driverId={screen.driverId} />;
  else if (screen.name === 'records') body = <RecordsScreen date={screen.date} />;
  else if (screen.name === 'drivers') body = <DriversScreen />;
  else body = <HomeScreen />;
  return (
    <>
      {body}
      <Toast />
    </>
  );
}
