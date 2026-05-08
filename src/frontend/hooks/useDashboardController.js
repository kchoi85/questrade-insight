import { useEffect } from 'react';
import { mountDashboard } from '../legacy/dashboardController.js';

export function useDashboardController() {
  useEffect(() => mountDashboard(), []);
}
