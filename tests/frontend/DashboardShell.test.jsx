import React from 'react';
import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../../src/frontend/hooks/useDashboardController.js', () => ({
  useDashboardController: vi.fn(),
}));

import { DashboardShell } from '../../src/frontend/components/layout/DashboardShell.jsx';

describe('DashboardShell', () => {
  it('renders the dashboard landmark content', () => {
    render(<DashboardShell />);

    expect(screen.getByText('Questrade Intelligence')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Refresh data' })).toBeTruthy();
  });
});
