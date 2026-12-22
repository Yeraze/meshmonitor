/**
 * @vitest-environment jsdom
 */

import React from 'react';
import { describe, it, expect, vi, beforeEach, Mock } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import TelemetryGraphs from './TelemetryGraphs';
import { ToastProvider } from './ToastContainer';
import { CsrfProvider } from '../contexts/CsrfContext';
import { SettingsProvider } from '../contexts/SettingsContext';

// Create a new QueryClient for each test
const createTestQueryClient = () =>
  new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
        gcTime: 0,
        staleTime: 0,
      },
    },
  });

// Shared QueryClient instance for tests that need rerender
let testQueryClient: QueryClient;

// Wrapper component for rerender support
const TestWrapper = ({ children }: { children: React.ReactNode }) => (
  <QueryClientProvider client={testQueryClient}>
    <CsrfProvider>
      <SettingsProvider>
        <ToastProvider>{children}</ToastProvider>
      </SettingsProvider>
    </CsrfProvider>
  </QueryClientProvider>
);

// Helper to render with all required providers
const renderWithProviders = (component: React.ReactElement) => {
  testQueryClient = createTestQueryClient();
  return render(component, { wrapper: TestWrapper });
};

// Mock AuthContext so tests don't require AuthProvider
vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => ({
    hasPermission: () => true,
    isAdmin: true,
    authenticated: true,
  }),
}));

// Telemetry endpoints now require a sourceId; the hooks resolve a fallback via
// useResolvedSourceId. Pin it so URL assertions stay deterministic.
vi.mock('../hooks/useResolvedSourceId', () => ({ useResolvedSourceId: () => 'src-test' }));

// Mock Recharts components to avoid rendering issues in tests
vi.mock('recharts', () => ({
  ComposedChart: ({ children }: { children?: React.ReactNode }) => <div data-testid="line-chart">{children}</div>,
  LineChart: ({ children }: { children?: React.ReactNode }) => <div data-testid="line-chart">{children}</div>,
  Line: () => null,
  Area: () => null,
  XAxis: () => null,
  YAxis: () => null,
  CartesianGrid: () => null,
  Tooltip: () => null,
  Legend: () => null,
  ResponsiveContainer: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
}));

// Mock fetch API
global.fetch = vi.fn();

describe('TelemetryGraphs Component', () => {
  const mockNodeId = '!testNode';

  const mockTelemetryData = [
    {
      id: 1,
      nodeId: mockNodeId,
      telemetryType: 'batteryLevel',
      timestamp: Date.now() - 3600000,
      value: 85,
    },
    {
      id: 2,
      nodeId: mockNodeId,
      telemetryType: 'batteryLevel',
      timestamp: Date.now() - 1800000,
      value: 80,
    },
    {
      id: 3,
      nodeId: mockNodeId,
      telemetryType: 'voltage',
      timestamp: Date.now() - 3600000,
      value: 3.7,
    },
    {
      id: 4,
      nodeId: mockNodeId,
      telemetryType: 'channelUtilization',
      timestamp: Date.now() - 3600000,
      value: 15.5,
    },
    {
      id: 5,
      nodeId: mockNodeId,
      telemetryType: 'airUtilTx',
      timestamp: Date.now() - 3600000,
      value: 5.2,
    },
  ];

  beforeEach(() => {
    vi.clearAllMocks();
    // Mock both settings fetch (for favorites), solar irradiance, CSRF token, and telemetry fetch
    (global.fetch as Mock).mockImplementation((url: string) => {
      if (url.includes('/api/settings')) {
        return Promise.resolve({
          ok: true,
          json: async () => ({}), // No favorites by default
        });
      }
      if (url.includes('/api/solar/irradiance')) {
        return Promise.resolve({
          ok: true,
          json: async () => ({
            count: 0,
            estimates: [],
          }),
        });
      }
      if (url.includes('/api/csrf-token')) {
        return Promise.resolve({
          ok: true,
          json: async () => ({ token: 'test-csrf-token' }),
        });
      }
      // Default to telemetry data
      return Promise.resolve({
        ok: true,
        json: async () => mockTelemetryData,
      });
    });
  });

  it('should fetch telemetry data on mount', async () => {
    renderWithProviders(<TelemetryGraphs nodeId={mockNodeId} />);

    await waitFor(() => {
      expect(global.fetch).toHaveBeenCalledWith(`/api/telemetry/${mockNodeId}?hours=24&sourceId=src-test`);
    });
  });

  it('purges telemetry with the resolved sourceId in the DELETE URL (#4963)', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    renderWithProviders(<TelemetryGraphs nodeId={mockNodeId} />);

    await waitFor(() => {
      expect(screen.getByText('telemetry.title')).toBeInTheDocument();
    });

    // Open the first widget's context menu and click Purge Data.
    fireEvent.click(screen.getAllByLabelText('telemetry.more_options')[0]);
    fireEvent.click(screen.getByText('telemetry.purge_data'));

    // The DELETE endpoint requires a sourceId; omitting it 400s and every
    // purge fails with the generic error toast (#4963).
    await waitFor(() => {
      const deleteCall = (global.fetch as Mock).mock.calls.find(
        ([, init]: [string, RequestInit?]) => init?.method === 'DELETE'
      );
      expect(deleteCall).toBeDefined();
      expect(deleteCall![0]).toContain(`/api/telemetry/${mockNodeId}/`);
      expect(deleteCall![0]).toContain('sourceId=src-test');
    });
  });

  it('should display telemetry title when data is available', async () => {
    renderWithProviders(<TelemetryGraphs nodeId={mockNodeId} />);

    await waitFor(() => {
      expect(screen.getByText('telemetry.title')).toBeInTheDocument();
    });
  });

  it('should display error state when fetch fails', async () => {
    (global.fetch as Mock).mockImplementation((url: string) => {
      if (url.includes('/api/settings')) {
        return Promise.resolve({
          ok: true,
          json: async () => ({}), // No favorites
        });
      }
      if (url.includes('/api/solar/irradiance')) {
        return Promise.resolve({
          ok: true,
          json: async () => ({
            count: 0,
            estimates: [],
          }),
        });
      }
      if (url.includes('/api/csrf-token')) {
        return Promise.resolve({
          ok: true,
          json: async () => ({ token: 'test-csrf-token' }),
        });
      }
      // Telemetry fetch fails
      return Promise.reject(new Error('Network error'));
    });

    renderWithProviders(<TelemetryGraphs nodeId={mockNodeId} />);

    await waitFor(() => {
      expect(screen.getByText(/Network error/)).toBeInTheDocument();
    });
  });

  it('should display no data message when telemetry is empty', async () => {
    (global.fetch as Mock).mockImplementation((url: string) => {
      if (url.includes('/api/settings')) {
        return Promise.resolve({
          ok: true,
          json: async () => ({}), // No favorites
        });
      }
      if (url.includes('/api/solar/irradiance')) {
        return Promise.resolve({
          ok: true,
          json: async () => ({
            count: 0,
            estimates: [],
          }),
        });
      }
      // Return empty telemetry
      if (url.includes('/api/csrf-token')) {
        return Promise.resolve({
          ok: true,
          json: async () => ({ token: 'test-csrf-token' }),
        });
      }
      return Promise.resolve({
        ok: true,
        json: async () => [],
      });
    });

    renderWithProviders(<TelemetryGraphs nodeId={mockNodeId} />);

    await waitFor(() => {
      expect(screen.getByText('telemetry.no_data')).toBeInTheDocument();
    });
  });

  it('should render chart containers for each telemetry type', async () => {
    renderWithProviders(<TelemetryGraphs nodeId={mockNodeId} />);

    await waitFor(() => {
      // Should have graph containers for telemetry types
      expect(screen.getByText('Battery Level')).toBeInTheDocument();
      expect(screen.getByText('Voltage')).toBeInTheDocument();
    });
  });

  it('should render chart component when data is available', async () => {
    renderWithProviders(<TelemetryGraphs nodeId={mockNodeId} />);

    await waitFor(() => {
      const charts = screen.getAllByTestId('line-chart');
      expect(charts.length).toBeGreaterThan(0);
    });
  });

  it('should handle multiple telemetry types in the data', async () => {
    renderWithProviders(<TelemetryGraphs nodeId={mockNodeId} />);

    await waitFor(() => {
      // Should render multiple graph containers
      const containers = document.querySelectorAll('.graph-container');
      expect(containers.length).toBe(4); // We have 4 different telemetry types
    });
  });

  it('should refresh data when node changes', async () => {
    const { rerender } = renderWithProviders(<TelemetryGraphs nodeId={mockNodeId} />);

    await waitFor(() => {
      expect(global.fetch).toHaveBeenCalledWith(`/api/telemetry/${mockNodeId}?hours=24&sourceId=src-test`);
    });

    const newNodeId = '!newNode';

    rerender(<TelemetryGraphs nodeId={newNodeId} />);

    await waitFor(() => {
      expect(global.fetch).toHaveBeenCalledWith(`/api/telemetry/${newNodeId}?hours=24&sourceId=src-test`);
    });
  });

  it('should handle API returning non-ok status', async () => {
    (global.fetch as Mock).mockImplementation((url: string) => {
      if (url.includes('/api/settings')) {
        return Promise.resolve({
          ok: true,
          json: async () => ({}),
        });
      }
      if (url.includes('/api/solar/irradiance')) {
        return Promise.resolve({
          ok: true,
          json: async () => ({
            count: 0,
            estimates: [],
          }),
        });
      }
      // Telemetry fetch returns non-ok
      if (url.includes('/api/csrf-token')) {
        return Promise.resolve({
          ok: true,
          json: async () => ({ token: 'test-csrf-token' }),
        });
      }
      return Promise.resolve({
        ok: false,
        status: 404,
        statusText: 'Not Found',
      });
    });

    renderWithProviders(<TelemetryGraphs nodeId={mockNodeId} />);

    await waitFor(() => {
      expect(screen.getByText(/Failed to fetch telemetry: 404 Not Found/)).toBeInTheDocument();
    });
  });

  it('should group data by telemetry type', async () => {
    // Mock multiple data points of same type
    const mockData = [
      { nodeId: mockNodeId, telemetryType: 'batteryLevel', value: 85, timestamp: Date.now() - 3600000 },
      { nodeId: mockNodeId, telemetryType: 'batteryLevel', value: 80, timestamp: Date.now() - 1800000 },
      { nodeId: mockNodeId, telemetryType: 'batteryLevel', value: 75, timestamp: Date.now() },
    ];

    (global.fetch as Mock).mockImplementation((url: string) => {
      if (url.includes('/api/settings')) {
        return Promise.resolve({
          ok: true,
          json: async () => ({}),
        });
      }
      if (url.includes('/api/solar/irradiance')) {
        return Promise.resolve({
          ok: true,
          json: async () => ({
            count: 0,
            estimates: [],
          }),
        });
      }
      if (url.includes('/api/csrf-token')) {
        return Promise.resolve({
          ok: true,
          json: async () => ({ token: 'test-csrf-token' }),
        });
      }
      return Promise.resolve({
        ok: true,
        json: async () => mockData,
      });
    });

    renderWithProviders(<TelemetryGraphs nodeId={mockNodeId} />);

    await waitFor(() => {
      // Should have one graph container for battery level
      expect(screen.getByText('Battery Level')).toBeInTheDocument();
      // Should render the chart
      expect(screen.getByTestId('line-chart')).toBeInTheDocument();
    });
  });

  it('should handle telemetry data with missing values gracefully', async () => {
    const incompleteData = [
      {
        id: 1,
        nodeId: mockNodeId,
        telemetryType: 'batteryLevel',
        timestamp: Date.now(),
        value: 0, // Use 0 instead of null for now
      },
    ];

    (global.fetch as Mock).mockImplementation((url: string) => {
      if (url.includes('/api/settings')) {
        return Promise.resolve({
          ok: true,
          json: async () => ({}),
        });
      }
      if (url.includes('/api/solar/irradiance')) {
        return Promise.resolve({
          ok: true,
          json: async () => ({
            count: 0,
            estimates: [],
          }),
        });
      }
      if (url.includes('/api/csrf-token')) {
        return Promise.resolve({
          ok: true,
          json: async () => ({ token: 'test-csrf-token' }),
        });
      }
      return Promise.resolve({
        ok: true,
        json: async () => incompleteData,
      });
    });

    renderWithProviders(<TelemetryGraphs nodeId={mockNodeId} />);

    await waitFor(() => {
      // Should handle gracefully without crashing
      expect(screen.getByText('telemetry.title')).toBeInTheDocument();
    });
  });

  it('should display correct labels for different telemetry types', async () => {
    const mockData = [
      { nodeId: mockNodeId, telemetryType: 'batteryLevel', value: 85, timestamp: Date.now() },
      { nodeId: mockNodeId, telemetryType: 'voltage', value: 3.7, timestamp: Date.now() },
      { nodeId: mockNodeId, telemetryType: 'channelUtilization', value: 15, timestamp: Date.now() },
      { nodeId: mockNodeId, telemetryType: 'airUtilTx', value: 5, timestamp: Date.now() },
    ];

    (global.fetch as Mock).mockImplementation((url: string) => {
      if (url.includes('/api/settings')) {
        return Promise.resolve({
          ok: true,
          json: async () => ({}),
        });
      }
      if (url.includes('/api/solar/irradiance')) {
        return Promise.resolve({
          ok: true,
          json: async () => ({
            count: 0,
            estimates: [],
          }),
        });
      }
      if (url.includes('/api/csrf-token')) {
        return Promise.resolve({
          ok: true,
          json: async () => ({ token: 'test-csrf-token' }),
        });
      }
      return Promise.resolve({
        ok: true,
        json: async () => mockData,
      });
    });

    renderWithProviders(<TelemetryGraphs nodeId={mockNodeId} />);

    await waitFor(() => {
      expect(screen.getByText('Battery Level')).toBeInTheDocument();
      expect(screen.getByText('Voltage')).toBeInTheDocument();
      expect(screen.getByText('Channel Utilization')).toBeInTheDocument();
      expect(screen.getByText('Air Utilization (TX)')).toBeInTheDocument();
    });
  });

  it('should display charts with correct units when provided', async () => {
    // Mock data with units
    const mockDataWithUnits = [
      { nodeId: mockNodeId, telemetryType: 'batteryLevel', value: 85, timestamp: Date.now(), unit: '%' },
      { nodeId: mockNodeId, telemetryType: 'voltage', value: 3.7, timestamp: Date.now(), unit: 'V' },
    ];

    (global.fetch as Mock).mockImplementation((url: string) => {
      if (url.includes('/api/settings')) {
        return Promise.resolve({
          ok: true,
          json: async () => ({}),
        });
      }
      if (url.includes('/api/solar/irradiance')) {
        return Promise.resolve({
          ok: true,
          json: async () => ({
            count: 0,
            estimates: [],
          }),
        });
      }
      if (url.includes('/api/csrf-token')) {
        return Promise.resolve({
          ok: true,
          json: async () => ({ token: 'test-csrf-token' }),
        });
      }
      return Promise.resolve({
        ok: true,
        json: async () => mockDataWithUnits,
      });
    });

    renderWithProviders(<TelemetryGraphs nodeId={mockNodeId} />);

    await waitFor(() => {
      expect(screen.getByText('Battery Level (%)')).toBeInTheDocument();
      expect(screen.getByText('Voltage (V)')).toBeInTheDocument();
    });
  });

  it('should format timestamps correctly', async () => {
    renderWithProviders(<TelemetryGraphs nodeId={mockNodeId} />);

    await waitFor(() => {
      const charts = screen.getAllByTestId('line-chart');
      expect(charts.length).toBeGreaterThan(0);
    });

    // The component should process and format the telemetry data
    // In a real test, we'd check the actual chart data, but since we're mocking Recharts,
    // we just verify the component doesn't crash when processing the data
  });

  describe('Air Quality Telemetry', () => {
    it('should display correct labels for air quality metrics', async () => {
      const mockAirQualityData = [
        { nodeId: mockNodeId, telemetryType: 'pm10Standard', value: 12, timestamp: Date.now(), unit: 'µg/m³' },
        { nodeId: mockNodeId, telemetryType: 'pm25Standard', value: 25, timestamp: Date.now(), unit: 'µg/m³' },
        { nodeId: mockNodeId, telemetryType: 'pm100Standard', value: 45, timestamp: Date.now(), unit: 'µg/m³' },
        { nodeId: mockNodeId, telemetryType: 'co2', value: 450, timestamp: Date.now(), unit: 'ppm' },
      ];

      (global.fetch as Mock).mockImplementation((url: string) => {
        if (url.includes('/api/settings')) {
          return Promise.resolve({
            ok: true,
            json: async () => ({}),
          });
        }
        if (url.includes('/api/solar/irradiance')) {
          return Promise.resolve({
            ok: true,
            json: async () => ({
              count: 0,
              estimates: [],
            }),
          });
        }
        if (url.includes('/api/csrf-token')) {
          return Promise.resolve({
            ok: true,
            json: async () => ({ token: 'test-csrf-token' }),
          });
        }
        return Promise.resolve({
          ok: true,
          json: async () => mockAirQualityData,
        });
      });

      renderWithProviders(<TelemetryGraphs nodeId={mockNodeId} />);

      await waitFor(() => {
        expect(screen.getByText('PM1.0 (Standard) (µg/m³)')).toBeInTheDocument();
        expect(screen.getByText('PM2.5 (Standard) (µg/m³)')).toBeInTheDocument();
        expect(screen.getByText('PM10 (Standard) (µg/m³)')).toBeInTheDocument();
        expect(screen.getByText('CO₂ (ppm)')).toBeInTheDocument();
      });
    });

    it('should display particle count labels correctly', async () => {
      const mockParticleData = [
        { nodeId: mockNodeId, telemetryType: 'particles03um', value: 1500, timestamp: Date.now(), unit: '#/0.1L' },
        { nodeId: mockNodeId, telemetryType: 'particles25um', value: 45, timestamp: Date.now(), unit: '#/0.1L' },
      ];

      (global.fetch as Mock).mockImplementation((url: string) => {
        if (url.includes('/api/settings')) {
          return Promise.resolve({
            ok: true,
            json: async () => ({}),
          });
        }
        if (url.includes('/api/solar/irradiance')) {
          return Promise.resolve({
            ok: true,
            json: async () => ({
              count: 0,
              estimates: [],
            }),
          });
        }
        if (url.includes('/api/csrf-token')) {
          return Promise.resolve({
            ok: true,
            json: async () => ({ token: 'test-csrf-token' }),
          });
        }
        return Promise.resolve({
          ok: true,
          json: async () => mockParticleData,
        });
      });

      renderWithProviders(<TelemetryGraphs nodeId={mockNodeId} />);

      await waitFor(() => {
        expect(screen.getByText('Particles 0.3µm (#/0.1L)')).toBeInTheDocument();
        expect(screen.getByText('Particles 2.5µm (#/0.1L)')).toBeInTheDocument();
      });
    });

    it('should display CO2 environmental readings correctly', async () => {
      const mockCo2Data = [
        { nodeId: mockNodeId, telemetryType: 'co2', value: 800, timestamp: Date.now(), unit: 'ppm' },
        { nodeId: mockNodeId, telemetryType: 'co2Temperature', value: 22.5, timestamp: Date.now(), unit: '°C' },
        { nodeId: mockNodeId, telemetryType: 'co2Humidity', value: 55, timestamp: Date.now(), unit: '%' },
      ];

      (global.fetch as Mock).mockImplementation((url: string) => {
        if (url.includes('/api/settings')) {
          return Promise.resolve({
            ok: true,
            json: async () => ({}),
          });
        }
        if (url.includes('/api/solar/irradiance')) {
          return Promise.resolve({
            ok: true,
            json: async () => ({
              count: 0,
              estimates: [],
            }),
          });
        }
        if (url.includes('/api/csrf-token')) {
          return Promise.resolve({
            ok: true,
            json: async () => ({ token: 'test-csrf-token' }),
          });
        }
        return Promise.resolve({
          ok: true,
          json: async () => mockCo2Data,
        });
      });

      renderWithProviders(<TelemetryGraphs nodeId={mockNodeId} />);

      await waitFor(() => {
        expect(screen.getByText('CO₂ (ppm)')).toBeInTheDocument();
        expect(screen.getByText('CO₂ Sensor Temperature (°C)')).toBeInTheDocument();
        expect(screen.getByText('CO₂ Sensor Humidity (%)')).toBeInTheDocument();
      });
    });
  });

  describe('Temperature Unit Conversion', () => {
    it('should display temperature in Celsius by default', async () => {
      const mockData = [
        {
          nodeId: mockNodeId,
          nodeNum: 1,
          telemetryType: 'temperature',
          value: 25,
          unit: '°C',
          timestamp: Date.now(),
          createdAt: Date.now(),
        },
      ];

      (global.fetch as Mock).mockImplementation((url: string) => {
        if (url.includes('/api/settings')) {
          return Promise.resolve({
            ok: true,
            json: async () => ({}),
          });
        }
        if (url.includes('/api/solar/irradiance')) {
          return Promise.resolve({
            ok: true,
            json: async () => ({
              count: 0,
              estimates: [],
            }),
          });
        }
        if (url.includes('/api/csrf-token')) {
          return Promise.resolve({
            ok: true,
            json: async () => ({ token: 'test-csrf-token' }),
          });
        }
        return Promise.resolve({
          ok: true,
          json: async () => mockData,
        });
      });

      renderWithProviders(<TelemetryGraphs nodeId={mockNodeId} />);

      await waitFor(() => {
        expect(screen.getByText('Temperature (°C)')).toBeInTheDocument();
      });
    });

    it('should display temperature in Fahrenheit when specified', async () => {
      const mockData = [
        {
          nodeId: mockNodeId,
          nodeNum: 1,
          telemetryType: 'temperature',
          value: 25, // Celsius value from API
          unit: '°C',
          timestamp: Date.now(),
          createdAt: Date.now(),
        },
      ];

      (global.fetch as Mock).mockImplementation((url: string) => {
        if (url.includes('/api/settings')) {
          return Promise.resolve({
            ok: true,
            json: async () => ({}),
          });
        }
        if (url.includes('/api/solar/irradiance')) {
          return Promise.resolve({
            ok: true,
            json: async () => ({
              count: 0,
              estimates: [],
            }),
          });
        }
        if (url.includes('/api/csrf-token')) {
          return Promise.resolve({
            ok: true,
            json: async () => ({ token: 'test-csrf-token' }),
          });
        }
        return Promise.resolve({
          ok: true,
          json: async () => mockData,
        });
      });

      renderWithProviders(<TelemetryGraphs nodeId={mockNodeId} temperatureUnit="F" />);

      await waitFor(() => {
        expect(screen.getByText('Temperature (°F)')).toBeInTheDocument();
      });
    });

    it('should convert the gauge value to Fahrenheit, not just the unit label', async () => {
      // Regression: gauge/numeric modes previously rendered the raw Celsius
      // value with a °F label (e.g. a 25°C node showed "25 °F").
      const mockData = [
        {
          nodeId: mockNodeId,
          nodeNum: 1,
          telemetryType: 'temperature',
          value: 25, // Celsius from API → should display as 77 °F
          unit: '°C',
          timestamp: Date.now(),
          createdAt: Date.now(),
        },
      ];

      (global.fetch as Mock).mockImplementation((url: string) => {
        if (url.includes('/api/settings')) {
          return Promise.resolve({
            ok: true,
            // Force this widget into gauge mode
            json: async () => ({
              telemetryWidgetModes: JSON.stringify({ [`${mockNodeId}_temperature`]: 'gauge' }),
            }),
          });
        }
        if (url.includes('/api/solar/irradiance')) {
          return Promise.resolve({ ok: true, json: async () => ({ success: true, data: { enabled: false, points: [] } }) });
        }
        if (url.includes('/api/csrf-token')) {
          return Promise.resolve({ ok: true, json: async () => ({ token: 'test-csrf-token' }) });
        }
        return Promise.resolve({ ok: true, json: async () => mockData });
      });

      renderWithProviders(<TelemetryGraphs nodeId={mockNodeId} temperatureUnit="F" />);

      await waitFor(() => {
        // 25°C → 77°F. The TelemetryGauge exposes "Gauge: <value> <unit>" as its aria-label.
        expect(screen.getByLabelText('Gauge: 77 °F')).toBeInTheDocument();
      });
      expect(screen.queryByLabelText('Gauge: 25 °F')).not.toBeInTheDocument();
    });

    it('should also convert soilTemperature and co2Temperature, not just temperature', async () => {
      const mockData = [
        {
          nodeId: mockNodeId,
          nodeNum: 1,
          telemetryType: 'soilTemperature',
          value: 0, // 0°C → 32°F
          unit: '°C',
          timestamp: Date.now(),
          createdAt: Date.now(),
        },
        {
          nodeId: mockNodeId,
          nodeNum: 1,
          telemetryType: 'co2Temperature',
          value: 100, // 100°C → 212°F
          unit: '°C',
          timestamp: Date.now(),
          createdAt: Date.now(),
        },
      ];

      (global.fetch as Mock).mockImplementation((url: string) => {
        if (url.includes('/api/settings')) {
          return Promise.resolve({ ok: true, json: async () => ({}) });
        }
        if (url.includes('/api/solar/irradiance')) {
          return Promise.resolve({ ok: true, json: async () => ({ success: true, data: { enabled: false, points: [] } }) });
        }
        if (url.includes('/api/csrf-token')) {
          return Promise.resolve({ ok: true, json: async () => ({ token: 'test-csrf-token' }) });
        }
        return Promise.resolve({ ok: true, json: async () => mockData });
      });

      renderWithProviders(<TelemetryGraphs nodeId={mockNodeId} temperatureUnit="F" />);

      await waitFor(() => {
        expect(screen.getByText('Soil Temperature (°F)')).toBeInTheDocument();
        expect(screen.getByText('CO₂ Sensor Temperature (°F)')).toBeInTheDocument();
      });
    });

    it('should handle mixed telemetry data with temperature conversion', async () => {
      const mockData = [
        {
          nodeId: mockNodeId,
          nodeNum: 1,
          telemetryType: 'temperature',
          value: 0, // 0°C = 32°F
          unit: '°C',
          timestamp: Date.now(),
          createdAt: Date.now(),
        },
        {
          nodeId: mockNodeId,
          nodeNum: 1,
          telemetryType: 'humidity',
          value: 65,
          unit: '%',
          timestamp: Date.now(),
          createdAt: Date.now(),
        },
        {
          nodeId: mockNodeId,
          nodeNum: 1,
          telemetryType: 'batteryLevel',
          value: 85,
          unit: '%',
          timestamp: Date.now(),
          createdAt: Date.now(),
        },
      ];

      (global.fetch as Mock).mockImplementation((url: string) => {
        if (url.includes('/api/settings')) {
          return Promise.resolve({
            ok: true,
            json: async () => ({}),
          });
        }
        if (url.includes('/api/solar/irradiance')) {
          return Promise.resolve({
            ok: true,
            json: async () => ({
              count: 0,
              estimates: [],
            }),
          });
        }
        if (url.includes('/api/csrf-token')) {
          return Promise.resolve({
            ok: true,
            json: async () => ({ token: 'test-csrf-token' }),
          });
        }
        return Promise.resolve({
          ok: true,
          json: async () => mockData,
        });
      });

      renderWithProviders(<TelemetryGraphs nodeId={mockNodeId} temperatureUnit="F" />);

      await waitFor(() => {
        // Temperature should show Fahrenheit
        expect(screen.getByText('Temperature (°F)')).toBeInTheDocument();
        // Other metrics should remain unchanged
        expect(screen.getByText('Humidity (%)')).toBeInTheDocument();
        expect(screen.getByText('Battery Level (%)')).toBeInTheDocument();
      });
    });

    it('should maintain temperature unit when data refreshes', async () => {
      const initialData = [
        {
          nodeId: mockNodeId,
          nodeNum: 1,
          telemetryType: 'temperature',
          value: 20,
          unit: '°C',
          timestamp: Date.now(),
          createdAt: Date.now(),
        },
      ];

      (global.fetch as Mock).mockImplementation((url: string) => {
        if (url.includes('/api/settings')) {
          return Promise.resolve({
            ok: true,
            json: async () => ({}),
          });
        }
        if (url.includes('/api/solar/irradiance')) {
          return Promise.resolve({
            ok: true,
            json: async () => ({
              count: 0,
              estimates: [],
            }),
          });
        }
        if (url.includes('/api/csrf-token')) {
          return Promise.resolve({
            ok: true,
            json: async () => ({ token: 'test-csrf-token' }),
          });
        }
        // Return telemetry data
        return Promise.resolve({
          ok: true,
          json: async () => initialData,
        });
      });

      const { rerender } = renderWithProviders(<TelemetryGraphs nodeId={mockNodeId} temperatureUnit="F" />);

      await waitFor(() => {
        expect(screen.getByText('Temperature (°F)')).toBeInTheDocument();
      });

      // Trigger a re-render (simulating a refresh)
      rerender(<TelemetryGraphs nodeId={mockNodeId} temperatureUnit="F" />);

      await waitFor(() => {
        // Should still be in Fahrenheit after refresh
        expect(screen.getByText('Temperature (°F)')).toBeInTheDocument();
      });
    });
  });

  describe('time range selector', () => {
    beforeEach(() => {
      window.localStorage.clear();
    });

    it('does not render the selector by default', async () => {
      renderWithProviders(<TelemetryGraphs nodeId={mockNodeId} />);

      await waitFor(() => {
        expect(screen.getByText('Battery Level')).toBeInTheDocument();
      });

      expect(screen.queryByRole('button', { name: '24h' })).not.toBeInTheDocument();
    });

    it('renders preset buttons and marks the active window when enabled', async () => {
      renderWithProviders(
        <TelemetryGraphs nodeId={mockNodeId} telemetryHours={24} showTimeRangeSelector />
      );

      await waitFor(() => {
        expect(screen.getByRole('button', { name: '15m' })).toBeInTheDocument();
      });

      // Caps at the 7-day retention window.
      expect(screen.getByRole('button', { name: '7d' })).toBeInTheDocument();

      // Defaults to the configured telemetryHours window.
      const active = screen.getByRole('button', { name: '24h' });
      expect(active).toHaveAttribute('aria-pressed', 'true');
    });

    it('refetches with the selected window and persists the choice', async () => {
      renderWithProviders(
        <TelemetryGraphs nodeId={mockNodeId} telemetryHours={24} showTimeRangeSelector />
      );

      await waitFor(() => {
        expect(global.fetch).toHaveBeenCalledWith(`/api/telemetry/${mockNodeId}?hours=24&sourceId=src-test`);
      });

      // findByRole retries until the buttons have rendered (the data query may
      // still be resolving right after the initial fetch fires).
      fireEvent.click(await screen.findByRole('button', { name: '1h' }));

      await waitFor(() => {
        expect(global.fetch).toHaveBeenCalledWith(`/api/telemetry/${mockNodeId}?hours=1&sourceId=src-test`);
      });

      expect(window.localStorage.getItem('deviceInfoTelemetryHours')).toBe('1');
    });

    it('requests a fractional window and shows a minutes title for 15m', async () => {
      renderWithProviders(
        <TelemetryGraphs nodeId={mockNodeId} telemetryHours={24} showTimeRangeSelector />
      );

      await waitFor(() => {
        expect(screen.getByRole('button', { name: '15m' })).toBeInTheDocument();
      });

      fireEvent.click(screen.getByRole('button', { name: '15m' }));

      await waitFor(() => {
        expect(global.fetch).toHaveBeenCalledWith(`/api/telemetry/${mockNodeId}?hours=0.25&sourceId=src-test`);
      });

      expect(screen.getByText('telemetry.title_minutes')).toBeInTheDocument();
    });

    it('fetches a custom start/end window from the averaged detail endpoint (#6829)', async () => {
      renderWithProviders(
        <TelemetryGraphs nodeId={mockNodeId} telemetryHours={24} showTimeRangeSelector />
      );

      fireEvent.click(await screen.findByRole('button', { name: 'telemetry.custom_range.button' }));
      // The picker opens on the last 7 days.
      fireEvent.click(screen.getByRole('button', { name: 'telemetry.custom_range.apply' }));

      await waitFor(() => {
        const urls = (global.fetch as ReturnType<typeof vi.fn>).mock.calls.map((c) => String(c[0]));
        const windowUrl = urls.find((u) => u.startsWith(`/api/telemetry/${mockNodeId}?start=`));
        expect(windowUrl).toBeDefined();
        const params = new URLSearchParams(windowUrl!.split('?')[1]);
        expect(params.get('types')).toBe('');
        expect(params.get('sourceId')).toBe('src-test');
        expect(Number(params.get('end'))).toBeGreaterThan(Number(params.get('start')));
      });
      // No preset stays pressed while the custom window is active.
      expect(await screen.findByRole('button', { name: '24h' })).toHaveAttribute('aria-pressed', 'false');
    });

    it('keeps the selector when the window is empty so it can be widened (#5498)', async () => {
      // A short window persisted from another node leaves this one empty.
      window.localStorage.setItem('deviceInfoTelemetryHours', '12');
      (global.fetch as Mock).mockImplementation((url: string) => {
        if (url.includes('/api/settings')) return Promise.resolve({ ok: true, json: async () => ({}) });
        if (url.includes('/api/solar/irradiance')) return Promise.resolve({ ok: true, json: async () => ({ success: true, data: { enabled: false, points: [] } }) });
        if (url.includes('/api/csrf-token')) return Promise.resolve({ ok: true, json: async () => ({ token: 't' }) });
        return Promise.resolve({ ok: true, json: async () => [] });
      });

      renderWithProviders(
        <TelemetryGraphs nodeId={mockNodeId} telemetryHours={24} showTimeRangeSelector />
      );

      expect(await screen.findByText('telemetry.no_data')).toBeInTheDocument();
      const active = screen.getByRole('button', { name: '12h' });
      expect(active).toHaveAttribute('aria-pressed', 'true');

      fireEvent.click(screen.getByRole('button', { name: '48h' }));
      await waitFor(() => {
        expect(global.fetch).toHaveBeenCalledWith(`/api/telemetry/${mockNodeId}?hours=48&sourceId=src-test`);
      });
    });

    it('shows only the empty message when the selector is off', async () => {
      (global.fetch as Mock).mockImplementation((url: string) => {
        if (url.includes('/api/settings')) return Promise.resolve({ ok: true, json: async () => ({}) });
        if (url.includes('/api/solar/irradiance')) return Promise.resolve({ ok: true, json: async () => ({ success: true, data: { enabled: false, points: [] } }) });
        if (url.includes('/api/csrf-token')) return Promise.resolve({ ok: true, json: async () => ({ token: 't' }) });
        return Promise.resolve({ ok: true, json: async () => [] });
      });

      renderWithProviders(<TelemetryGraphs nodeId={mockNodeId} telemetryHours={24} />);

      expect(await screen.findByText('telemetry.no_data')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: '24h' })).not.toBeInTheDocument();
    });

    it('seeds the initial window from a persisted choice', async () => {
      window.localStorage.setItem('deviceInfoTelemetryHours', '48');

      renderWithProviders(
        <TelemetryGraphs nodeId={mockNodeId} telemetryHours={24} showTimeRangeSelector />
      );

      await waitFor(() => {
        expect(global.fetch).toHaveBeenCalledWith(`/api/telemetry/${mockNodeId}?hours=48&sourceId=src-test`);
      });

      // findByRole retries until the data query renders the selector buttons,
      // which can lag the initial fetch on slower CI runners.
      const active = await screen.findByRole('button', { name: '48h' });
      expect(active).toHaveAttribute('aria-pressed', 'true');
    });
  });

  describe('device counter captions and transport series filtering (#5101 P3 WP2)', () => {
    const mockDeviceCounterData = (url: string) => {
      if (url.includes('/api/settings')) {
        return Promise.resolve({ ok: true, json: async () => ({}) });
      }
      if (url.includes('/api/solar/irradiance')) {
        return Promise.resolve({ ok: true, json: async () => ({ success: true, data: { enabled: false, points: [] } }) });
      }
      if (url.includes('/api/csrf-token')) {
        return Promise.resolve({ ok: true, json: async () => ({ token: 'test-csrf-token' }) });
      }
      return Promise.resolve({
        ok: true,
        json: async () => [
          { nodeId: mockNodeId, telemetryType: 'batteryLevel', timestamp: Date.now() - 3600000, value: 85 },
          { nodeId: mockNodeId, telemetryType: 'numPacketsRx', timestamp: Date.now() - 3600000, value: 42 },
          { nodeId: mockNodeId, telemetryType: 'systemNodesHeardRf', timestamp: Date.now() - 3600000, value: 3 },
          { nodeId: mockNodeId, telemetryType: 'systemNodesHeardUdp', timestamp: Date.now() - 3600000, value: 1 },
          { nodeId: mockNodeId, telemetryType: 'systemPacketsRxMqtt', timestamp: Date.now() - 3600000, value: 5 },
        ],
      });
    };

    it('shows the device-counter caption on the numPacketsRx widget but not on batteryLevel', async () => {
      (global.fetch as Mock).mockImplementation(mockDeviceCounterData);

      renderWithProviders(<TelemetryGraphs nodeId={mockNodeId} />);

      await screen.findByText('Battery Level');
      // Only the one device-counter type (numPacketsRx) among the fetched
      // rows should surface the caption.
      expect(screen.getAllByText('telemetry.device_counter_note')).toHaveLength(1);
    });

    it('does not draw the transport series component types as their own single-line graphs', async () => {
      (global.fetch as Mock).mockImplementation(mockDeviceCounterData);

      renderWithProviders(<TelemetryGraphs nodeId={mockNodeId} />);

      await screen.findByText('Battery Level');
      // Component types feed the combined TransportSeriesGraphs charts
      // elsewhere; they must not also appear as single-metric graphs here.
      expect(screen.queryByText('Nodes Heard RF (MeshMonitor)')).not.toBeInTheDocument();
      expect(screen.queryByText('Nodes Heard UDP (MeshMonitor)')).not.toBeInTheDocument();
      expect(screen.queryByText('Packets RX MQTT (MeshMonitor)')).not.toBeInTheDocument();
      // batteryLevel and the device-counter numPacketsRx graph are unaffected.
      expect(screen.getByText('Battery Level')).toBeInTheDocument();
      expect(screen.getByText('Packets RX (Device)')).toBeInTheDocument();
    });
  });

  describe('Battery (estimated) favorite (#6674)', () => {
    const voltageOnly = (favorites: Array<{ nodeId: string; telemetryType: string }>) => (url: string) => {
      if (url.includes('/api/settings')) {
        return Promise.resolve({
          ok: true,
          json: async () => ({ telemetryFavorites: JSON.stringify(favorites) }),
        });
      }
      if (url.includes('/api/solar/irradiance')) {
        return Promise.resolve({ ok: true, json: async () => ({ count: 0, estimates: [] }) });
      }
      if (url.includes('/api/csrf-token')) {
        return Promise.resolve({ ok: true, json: async () => ({ token: 'test-csrf-token' }) });
      }
      if (url.includes('/api/battery-chemistry')) {
        return Promise.resolve({ ok: true, json: async () => ({ success: true, data: {} }) });
      }
      return Promise.resolve({
        ok: true,
        json: async () => [
          { nodeId: mockNodeId, telemetryType: 'voltage', timestamp: Date.now() - 3600000, value: 3.9, unit: 'V' },
          { nodeId: mockNodeId, telemetryType: 'airUtilTx', timestamp: Date.now() - 3600000, value: 5.2 },
        ],
      });
    };

    const estimateWidgets = () =>
      screen.getAllByText('Battery (estimated) (%)').map((title) => title.closest('.graph-container') as HTMLElement);

    it('shows the favorite star on the estimate, without the purge menu', async () => {
      (global.fetch as Mock).mockImplementation(voltageOnly([]));
      renderWithProviders(<TelemetryGraphs nodeId={mockNodeId} />);

      await screen.findByText('Battery (estimated) (%)');
      const [widget] = estimateWidgets();
      const star = widget.querySelector('.favorite-btn');
      expect(star).not.toBeNull();
      // A toggle named for its graph (#6365); the key's English is "Favorite {{name}}".
      expect(star!.getAttribute('aria-label')).toBe('telemetry.favorite_graph');
      expect(star!.getAttribute('aria-pressed')).toBe('false');
      // No stored rows to purge or clean.
      expect(widget.querySelector('.graph-menu-btn')).toBeNull();
    });

    it('a favorited estimate shows starred, in the Favorites group, first', async () => {
      (global.fetch as Mock).mockImplementation(
        voltageOnly([{ nodeId: mockNodeId, telemetryType: 'battery_estimated' }])
      );
      renderWithProviders(<TelemetryGraphs nodeId={mockNodeId} />);

      await waitFor(() => expect(screen.getAllByText('Battery (estimated) (%)')).toHaveLength(2));
      const favSection = document.querySelector('section[aria-labelledby="telemetry-cat-favorites"]') as HTMLElement;
      expect(favSection).not.toBeNull();
      // The Favorites group is drawn first and holds the estimate.
      expect(document.querySelector('section.telemetry-category')).toBe(favSection);
      const titles = Array.from(favSection.querySelectorAll('.graph-title')).map((el) => el.textContent?.trim());
      expect(titles).toEqual(['Battery (estimated) (%)']);
      for (const widget of estimateWidgets()) {
        expect(widget.querySelector('.favorite-btn')!.classList.contains('favorited')).toBe(true);
      }
    });

    it('clicking the star saves battery_estimated to the favorites list', async () => {
      (global.fetch as Mock).mockImplementation(voltageOnly([]));
      renderWithProviders(<TelemetryGraphs nodeId={mockNodeId} />);

      await screen.findByText('Battery (estimated) (%)');
      fireEvent.click(estimateWidgets()[0].querySelector('.favorite-btn')!);

      await waitFor(() => {
        const post = (global.fetch as Mock).mock.calls.find(
          ([url, init]: [string, RequestInit?]) => url.includes('/api/settings') && init?.method === 'POST'
        );
        expect(post).toBeDefined();
        const saved = JSON.parse(JSON.parse(post![1].body as string).telemetryFavorites);
        expect(saved).toEqual([{ nodeId: mockNodeId, telemetryType: 'battery_estimated' }]);
      });
    });
  });
});
