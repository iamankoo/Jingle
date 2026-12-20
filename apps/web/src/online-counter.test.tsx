import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { OnlineCounter } from './features/home/OnlineCounter';
import { createMockServices } from './services/mock';
import { ServicesProvider } from './services/context';

describe('online counter wording', () => {
  it.each([
    [0, '0 people online'],
    [1, '1 person online'],
    [2, '2 people online'],
  ])('reads correctly for %i', (count, text) => {
    const services = createMockServices();
    const onlineCount = { subscribe: (listener: (n: number) => void) => (listener(count), () => {}) };
    const { container } = render(
      <ServicesProvider services={{ ...services, realtime: { ...services.realtime, onlineCount } }}>
        <OnlineCounter />
      </ServicesProvider>,
    );
    expect(screen.getByTestId('online-count')).toHaveTextContent(String(count));
    expect(container.textContent).toContain(text);
  });
});
