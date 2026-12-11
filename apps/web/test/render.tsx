import { render } from '@testing-library/react';
import type { ReactElement } from 'react';
import { MemoryRouter } from 'react-router';
import { App } from '../src/App';
import { createMockServices, type MockOptions } from '../src/services/mock';
import { ServicesProvider } from '../src/services/context';
import type { Services } from '../src/services/types';
import { AppStateProvider } from '../src/state/appState';

export function renderApp(options: { path?: string; mock?: MockOptions; element?: ReactElement } = {}) {
  const services: Services = createMockServices({ production: false, scenario: { latencyMs: 0 }, ...options.mock });
  const utils = render(
    <ServicesProvider services={services}>
      <AppStateProvider>
        <MemoryRouter initialEntries={[options.path ?? '/']}>{options.element ?? <App />}</MemoryRouter>
      </AppStateProvider>
    </ServicesProvider>,
  );
  return { services, ...utils };
}
