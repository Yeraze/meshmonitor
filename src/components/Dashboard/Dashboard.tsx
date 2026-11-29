import React, { useState, useMemo, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { arrayMove } from '@dnd-kit/sortable';
import { DragEndEvent } from '@dnd-kit/core';
import '../Dashboard.css';
import { logger } from '../../utils/logger';
import { useCsrfFetch } from '../../hooks/useCsrfFetch';
import { type TelemetryData } from '../../hooks/useTelemetry';
import AddWidgetModal from '../AddWidgetModal';
import { DashboardHeader, DashboardFilters, DashboardGrid } from './components';
import { useDashboardData, useDashboardFilters, useCustomWidgets } from './hooks';
import { type DashboardProps } from './types';
import { meshtasticDashboardSource } from './dataSources';
import { useSettings } from '../../contexts/SettingsContext';
import { useSource } from '../../contexts/SourceContext';
import { CHART_Y_RANGE_SETTING, withChartYRange, type ChartYRange } from '../../utils/chartYRange';
import { SourceNotConnectedNotice } from '../common/SourceNotConnectedNotice';
import { useToggleFavorite } from '../../hooks/useFavorites';

const Dashboard: React.FC<DashboardProps> = React.memo(
  ({
    temperatureUnit = 'C',
    telemetryHours: _telemetryHours = 24,
    favoriteTelemetryStorageDays = 7,
    baseUrl,
    currentNodeId = null,
    canEdit = true,
    onOpenNodeDetails,
    dataSource = meshtasticDashboardSource,
  }) => {
    const { t } = useTranslation();
    const csrfFetch = useCsrfFetch();
    const { solarMonitoringEnabled, preferredDashboardSortOption, distanceUnit } = useSettings();
    const { sourceId } = useSource();
    const sourceQuery = sourceId ? `?sourceId=${encodeURIComponent(sourceId)}` : '';

    // Modal state
    const [showAddWidgetModal, setShowAddWidgetModal] = useState(false);

    // Track telemetry data from charts for global time range calculation
    const [telemetryDataMap, setTelemetryDataMap] = useState<Map<string, TelemetryData[]>>(new Map());

    // Data fetching hook
    const {
      favorites,
      setFavorites,
      customOrder,
      setCustomOrder,
      nodes,
      customWidgets,
      setCustomWidgets,
      solarVisibility,
      setSolarVisibility,
      chartYRanges,
      setChartYRanges,
      loading,
      error,
      notConnected,
    } = useDashboardData({ dataSource });

    // Get solar visibility for a specific chart (uses type-based default if not set)
    const getSolarVisibility = useCallback((nodeId: string, telemetryType: string): boolean => {
      const key = `${nodeId}-${telemetryType}`;
      if (key in solarVisibility) {
        return solarVisibility[key];
      }
      // Default based on telemetry type (per-source — Meshtastic and MeshCore
      // each carry their own default-on type lists).
      return dataSource.solarDefaultTypes.has(telemetryType);
    }, [solarVisibility, dataSource]);

    // Toggle solar visibility for a specific chart and save to server
    const handleToggleSolar = useCallback(async (nodeId: string, telemetryType: string, show: boolean) => {
      const key = `${nodeId}-${telemetryType}`;
      const newSolarVisibility = {
        ...solarVisibility,
        [key]: show,
      };

      // Update local state immediately
      setSolarVisibility(newSolarVisibility);

      // Save to server
      try {
        await csrfFetch(`${baseUrl}/api/settings${sourceQuery}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ dashboardSolarVisibility: JSON.stringify(newSolarVisibility) }),
        });
      } catch (err) {
        logger.error('Error saving solar visibility:', err);
      }
    }, [solarVisibility, setSolarVisibility, csrfFetch, baseUrl, sourceQuery]);

    // Fixed Y-axis range per chart widget (#6348), keyed like solar visibility.
    const getYRange = useCallback(
      (nodeId: string, telemetryType: string): ChartYRange | null =>
        chartYRanges[`${nodeId}-${telemetryType}`] ?? null,
      [chartYRanges],
    );

    const handleYRangeChange = useCallback(async (nodeId: string, telemetryType: string, range: ChartYRange | null) => {
      const next = withChartYRange(chartYRanges, `${nodeId}-${telemetryType}`, range);
      setChartYRanges(next);
      try {
        await csrfFetch(`${baseUrl}/api/settings${sourceQuery}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ [CHART_Y_RANGE_SETTING]: JSON.stringify(next) }),
        });
      } catch (err) {
        logger.error('Error saving chart Y-axis range:', err);
      }
    }, [chartYRanges, setChartYRanges, csrfFetch, baseUrl, sourceQuery]);

    // Filters hook
    const {
      searchQuery,
      setSearchQuery,
      selectedNode,
      setSelectedNode,
      selectedType,
      setSelectedType,
      selectedRoles,
      sortOption,
      setSortOption,
      daysToView,
      setDaysToView,
      roleDropdownOpen,
      handleToggleRoleDropdown,
      handleClearRoleFilter,
      handleToggleRole,
      filteredAndSortedFavorites,
      uniqueNodes,
      uniqueTelemetryTypes,
      uniqueDeviceRoles,
    } = useDashboardFilters({
      favorites,
      nodes,
      customOrder,
      favoriteTelemetryStorageDays,
      defaultSortOption: preferredDashboardSortOption,
      dataSource,
    });

    // Widgets hook
    const { addWidget, removeWidget, addNodeToWidget, removeNodeFromWidget, selectTracerouteNode, updateWidgetConfig } = useCustomWidgets({
      baseUrl,
      customWidgets,
      setCustomWidgets,
    });

    // Callback for charts to report their data (for global time range)
    const handleDataLoaded = useCallback((key: string, data: TelemetryData[]) => {
      setTelemetryDataMap(prev => {
        const next = new Map(prev);
        next.set(key, data);
        return next;
      });
    }, []);

    // Calculate global time range across all telemetry data
    const globalTimeRange = useMemo((): [number, number] | null => {
      let minTime = Infinity;
      let maxTime = -Infinity;

      telemetryDataMap.forEach(data => {
        data.forEach(item => {
          if (item.timestamp < minTime) minTime = item.timestamp;
          if (item.timestamp > maxTime) maxTime = item.timestamp;
        });
      });

      if (minTime === Infinity || maxTime === -Infinity) {
        return null;
      }

      return [minTime, maxTime];
    }, [telemetryDataMap]);

    const globalMinTime = globalTimeRange ? globalTimeRange[0] : undefined;

    // Handle drag end
    const handleDragEnd = useCallback(
      async (event: DragEndEvent) => {
        const { active, over } = event;

        if (over && active.id !== over.id) {
          const oldIndex = filteredAndSortedFavorites.findIndex(f => `${f.nodeId}-${f.telemetryType}` === active.id);
          const newIndex = filteredAndSortedFavorites.findIndex(f => `${f.nodeId}-${f.telemetryType}` === over.id);

          const newOrder = arrayMove(filteredAndSortedFavorites, oldIndex, newIndex);
          const newCustomOrder = newOrder.map(f => `${f.nodeId}-${f.telemetryType}`);

          setCustomOrder(newCustomOrder);
          setSortOption('custom');

          // Save to Local Storage
          try {
            localStorage.setItem('telemetryCustomOrder', JSON.stringify(newCustomOrder));
          } catch (err) {
            logger.error('Error saving custom order to Local Storage:', err);
          }

          // Save to server
          try {
            await csrfFetch(`${baseUrl}/api/settings${sourceQuery}`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ telemetryCustomOrder: JSON.stringify(newCustomOrder) }),
            });
          } catch (err) {
            logger.error('Error saving custom order:', err);
          }
        }
      },
      [filteredAndSortedFavorites, setCustomOrder, setSortOption, csrfFetch, baseUrl, sourceQuery]
    );

    // Add a telemetry widget from the Add Widget node picker (#6599). This IS
    // the node-detail star: the same favorites setting, written by the same
    // mutation, so the star and the widget stay in sync.
    const toggleFavoriteMutation = useToggleFavorite({
      baseUrl,
      onError: (message) => logger.error('Error adding telemetry widget:', message),
    });
    const addTelemetryWidget = useCallback(
      async (nodeId: string, telemetryType: string) => {
        if (favorites.some(f => f.nodeId === nodeId && f.telemetryType === telemetryType)) return;
        const current = new Set(favorites.filter(f => f.nodeId === nodeId).map(f => f.telemetryType));
        await toggleFavoriteMutation.mutateAsync({ nodeId, telemetryType, currentFavorites: current });
        setFavorites(prev =>
          prev.some(f => f.nodeId === nodeId && f.telemetryType === telemetryType)
            ? prev
            : [...prev, { nodeId, telemetryType }],
        );
      },
      [favorites, setFavorites, toggleFavoriteMutation],
    );

    // Remove favorite
    const removeFavorite = useCallback(
      async (nodeId: string, telemetryType: string) => {
        try {
          const newFavorites = favorites.filter(f => !(f.nodeId === nodeId && f.telemetryType === telemetryType));

          // Update local state
          setFavorites(newFavorites);

          // Remove from telemetry data map
          const key = `${nodeId}-${telemetryType}`;
          setTelemetryDataMap(prev => {
            const next = new Map(prev);
            next.delete(key);
            return next;
          });

          // Save to server
          await csrfFetch(`${baseUrl}/api/settings${sourceQuery}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ telemetryFavorites: JSON.stringify(newFavorites) }),
          });
        } catch (err) {
          logger.error('Error removing favorite:', err);
          // Revert on error
          window.location.reload();
        }
      },
      [favorites, setFavorites, baseUrl, csrfFetch, sourceQuery]
    );

    if (loading) {
      return <div className="dashboard-loading">{t('dashboard.loading')}</div>;
    }

    if (notConnected) {
      return <SourceNotConnectedNotice />;
    }

    if (error) {
      return <div className="dashboard-error">{t('dashboard.error', { error })}</div>;
    }

    const hours = daysToView * 24;
    const hasContent = favorites.length > 0 || customWidgets.length > 0;

    return (
      <div className="dashboard">
        <DashboardHeader
          favoritesCount={favorites.length}
          daysToView={daysToView}
          onAddWidgetClick={() => setShowAddWidgetModal(true)}
          showAddWidget={dataSource.widgets.supported.size > 0}
        />

        {dataSource.widgets.supported.size > 0 && (
          <AddWidgetModal
            supported={dataSource.widgets.supported}
            isOpen={showAddWidgetModal}
            onClose={() => setShowAddWidgetModal(false)}
            onAddWidget={addWidget}
            telemetryPicker={{ nodes, dataSource, favorites, onAdd: addTelemetryWidget }}
          />
        )}

        <DashboardFilters
          daysToView={daysToView}
          maxDays={favoriteTelemetryStorageDays}
          onDaysToViewChange={setDaysToView}
          searchQuery={searchQuery}
          onSearchChange={setSearchQuery}
          selectedNode={selectedNode}
          onNodeChange={setSelectedNode}
          uniqueNodes={uniqueNodes}
          selectedType={selectedType}
          onTypeChange={setSelectedType}
          uniqueTypes={uniqueTelemetryTypes}
          selectedRoles={selectedRoles}
          uniqueRoles={uniqueDeviceRoles}
          roleDropdownOpen={roleDropdownOpen}
          onToggleRoleDropdown={handleToggleRoleDropdown}
          onClearRoleFilter={handleClearRoleFilter}
          onToggleRole={handleToggleRole}
          sortOption={sortOption}
          onSortChange={setSortOption}
        />

        {hasContent && (
          <DashboardGrid
            customWidgets={customWidgets}
            onRemoveWidget={removeWidget}
            onAddNodeToWidget={addNodeToWidget}
            onRemoveNodeFromWidget={removeNodeFromWidget}
            onSelectTracerouteNode={selectTracerouteNode}
            onOpenNodeDetails={onOpenNodeDetails}
            onUpdateWidgetConfig={updateWidgetConfig}
            distanceUnit={distanceUnit}
            favorites={filteredAndSortedFavorites}
            nodes={nodes}
            currentNodeId={currentNodeId}
            temperatureUnit={temperatureUnit}
            hours={hours}
            baseUrl={baseUrl}
            globalTimeRange={globalTimeRange}
            globalMinTime={globalMinTime}
            onRemoveFavorite={removeFavorite}
            onDataLoaded={handleDataLoaded}
            onDragEnd={handleDragEnd}
            widgetsCount={customWidgets.length}
            favoritesCount={favorites.length}
            filteredCount={filteredAndSortedFavorites.length}
            canEdit={canEdit}
            sourceKind={dataSource.kind}
            voltageFallback={dataSource.widgets.voltageFallback}
            solarMonitoringEnabled={solarMonitoringEnabled}
            getSolarVisibility={getSolarVisibility}
            onToggleSolar={handleToggleSolar}
            getYRange={getYRange}
            onYRangeChange={handleYRangeChange}
          />
        )}

        {!hasContent && (
          <div className="dashboard-empty">
            <h2>{t('dashboard.empty_title')}</h2>
            <p>{t('dashboard.empty_description')}</p>
          </div>
        )}
      </div>
    );
  }
);

Dashboard.displayName = 'Dashboard';

export default Dashboard;
