import React, { useEffect, useState } from 'react';
import ForgeReconciler, {
  Badge,
  Button,
  DynamicTable,
  Heading,
  Inline,
  SectionMessage,
  Stack,
  Text,
} from '@forge/react';
import { invoke } from '@forge/bridge';

const App = () => {
  const [audit, setAudit] = useState(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isBusy, setIsBusy] = useState(false);
  const [showHistory, setShowHistory] = useState(true);
  const [notice, setNotice] = useState(null);
  const [error, setError] = useState(null);

  useEffect(() => {
    let isMounted = true;

    invoke('getAudit')
        .then((record) => {
          if (isMounted) {
            setAudit(record);
          }
        })
        .catch((requestError) => {
          if (isMounted) {
            setError(requestError.message || 'Unable to load the compliance audit.');
          }
        })
        .finally(() => {
          if (isMounted) {
            setIsLoading(false);
          }
        });

    return () => {
      isMounted = false;
    };
  }, []);

  const runAudit = async () => {
    setIsBusy(true);
    setError(null);
    try {
      const record = await invoke('runAuditNow');
      setAudit(record);
      return record;
    } catch (requestError) {
      setError(requestError.message || 'Unable to run the compliance audit.');
      return null;
    } finally {
      setIsBusy(false);
    }
  };

  const seedPolicy = async () => {
    setIsBusy(true);
    setError(null);
    setNotice(null);
    try {
      const result = await invoke('seedSampleConfluencePolicy');
      setNotice(
          result?.title
              ? `Created Confluence SOP: ${result.title}`
              : result?.message || 'No Confluence SOP was created; using the built-in policy fallback.'
      );

      const record = await invoke('runAuditNow');
      setAudit(record);
    } catch (requestError) {
      setError(requestError.message || 'Unable to seed the Confluence SOP.');
    } finally {
      setIsBusy(false);
    }
  };

  const rows = (audit?.checks ?? []).map((check, index) => ({
    key: `check-${index}`,
    cells: [
      { key: `control-${index}`, content: check.name },
      {
        key: `status-${index}`,
        content: (
            <Badge appearance={check.passed ? 'added' : 'removed'}>
              {check.passed ? 'PASS' : 'FAIL'}
            </Badge>
        ),
      },
      { key: `finding-${index}`, content: check.detail },
    ],
  }));

  const head = {
    cells: [
      { key: 'control', content: 'Control' },
      { key: 'status', content: 'Status' },
      { key: 'finding', content: 'Audit Finding' },
    ],
  };

  const historyItems = audit?.history ?? [];

  const historyHead = {
    cells: [
      { key: 'verdict', content: 'Verdict' },
      { key: 'hash', content: 'SHA-256' },
      { key: 'summary', content: 'Snapshot Summary' },
      { key: 'time', content: 'Timestamp' },
    ],
  };

  const historyRows = historyItems.map((entry, index) => ({
    key: `history-${index}`,
    cells: [
      {
        key: `h-verdict-${index}`,
        content: (
            <Badge appearance={entry.verdict === 'PASS' ? 'added' : 'removed'}>
              {entry.verdict}
            </Badge>
        ),
      },
      { key: `h-hash-${index}`, content: entry.auditHash || 'N/A' },
      { key: `h-summary-${index}`, content: entry.summary || 'Audit evaluated' },
      {
        key: `h-time-${index}`,
        content: entry.updatedAt ? new Date(entry.updatedAt).toLocaleString() : 'N/A',
      },
    ],
  }));

  return (
      <Stack space="space.200">
        <Inline spread="space-between" alignBlock="center">
          {audit ? (
              <Badge appearance={audit.verdict === 'PASS' ? 'added' : 'removed'}>
                {audit.verdict === 'PASS' ? 'PASS' : 'BLOCKED'}
              </Badge>
          ) : (
              <Text>{isLoading ? 'Loading audit…' : 'Audit unavailable'}</Text>
          )}
          <Inline space="space.100">
            <Button appearance="default" isDisabled={isBusy || isLoading} onClick={seedPolicy}>
              Seed SOP
            </Button>
            <Button appearance="primary" isDisabled={isBusy || isLoading} onClick={runAudit}>
              Run Audit
            </Button>
          </Inline>
        </Inline>

        {notice && (
            <SectionMessage appearance="confirmation" title="Confluence SOP">
              <Text>{notice}</Text>
            </SectionMessage>
        )}

        {error && (
            <SectionMessage appearance="error" title="Audit request failed">
              <Text>{error}</Text>
            </SectionMessage>
        )}

        {audit && (
            <SectionMessage title="Audit details">
              <Stack space="space.100">
                <Text>SHA-256 audit hash: {audit.auditHash || 'Unavailable'}</Text>
                <Text>
                  Active policies: {audit.policiesApplied?.length ? audit.policiesApplied.join(', ') : 'None'}
                </Text>
                <Text>
                  Last updated:{' '}
                  {audit.updatedAt ? new Date(audit.updatedAt).toLocaleString() : 'Unavailable'}
                </Text>
              </Stack>
            </SectionMessage>
        )}

        <DynamicTable head={head} rows={rows} rowsPerPage={10} defaultPage={1} />

        <Stack space="space.100">
          <Inline spread="space-between" alignBlock="center">
            <Heading as="h4">Audit Ledger History ({historyItems.length})</Heading>
            <Button
                appearance="subtle"
                onClick={() => setShowHistory((prev) => !prev)}
            >
              {showHistory ? 'Hide History' : 'Show History'}
            </Button>
          </Inline>

          {showHistory && (
              historyRows.length > 0 ? (
                  <DynamicTable
                      head={historyHead}
                      rows={historyRows}
                      rowsPerPage={5}
                      defaultPage={1}
                  />
              ) : (
                  <Text>No prior audit snapshots recorded yet. Run an audit to log the first entry.</Text>
              )
          )}
        </Stack>
      </Stack>
  );
};

ForgeReconciler.render(
    <React.StrictMode>
      <App />
    </React.StrictMode>
);
