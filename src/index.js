import Resolver from '@forge/resolver';
import api, { route } from '@forge/api';
import { kvs } from '@forge/kvs';
import crypto from 'crypto';

const resolver = new Resolver();
const MAX_HISTORY_ITEMS = 10;

function computeAuditHash(prevHash, payload) {
    return crypto.createHash('sha256').update(`${prevHash}:${payload}`).digest('hex').slice(0, 16);
}

async function getOrFallbackPolicies() {
    try {
        const cql = 'label = "compliance-policy"';
        const res = await api
            .asApp()
            .requestConfluence(route`/wiki/rest/api/content/search?cql=${cql}&expand=body.storage&limit=5`);
        const data = await res.json();

        if (data.results && data.results.length > 0) {
            return data.results.map((p) => ({
                title: p.title,
                rules: String(p.body?.storage?.value ?? '').replace(/<[^>]+>/g, ' ').trim(),
            }));
        }
    } catch (err) {
        console.warn('Confluence policy lookup fallback triggered:', err);
    }

    return [
        {
            title: 'Default Regulated Release SOP (Built-in)',
            rules: 'Requires Segregation of Duties (Assignee != Reporter), zero open blocking issues, and verified test evidence.',
        },
    ];
}

async function evaluateIssueCompliance(issueKey) {
    const issueRes = await api
        .asApp()
        .requestJira(route`/rest/api/3/issue/${issueKey}?fields=summary,assignee,reporter,issuelinks,status`);
    const issue = await issueRes.json();

    const fields = issue.fields ?? {};
    const assigneeId = fields.assignee?.accountId ?? null;
    const reporterId = fields.reporter?.accountId ?? null;

    const existing = await kvs.get(`audit:${issueKey}`);
    const evidence = existing?.evidence ?? [];
    const policies = await getOrFallbackPolicies();

    // Rule 1: Segregation of Duties
    const sodPassed = Boolean(assigneeId && reporterId && assigneeId !== reporterId);

    // Rule 2: Zero Open Blocking Issues
    const openBlockers = (fields.issuelinks ?? []).filter(
        (link) =>
            link.type?.inward === 'is blocked by' &&
            link.inwardIssue?.fields?.status?.statusCategory?.key !== 'done'
    );
    const blockersPassed = openBlockers.length === 0;

    // Rule 3: Verified Test or Security Evidence Logged
    const evidencePassed = evidence.length > 0;

    const checks = [
        {
            name: 'Segregation of Duties',
            passed: sodPassed,
            detail: sodPassed
                ? 'Assignee and Reporter are distinct engineers.'
                : 'Violation: Assignee must be assigned and different from Reporter.',
        },
        {
            name: 'Zero Blocking Dependencies',
            passed: blockersPassed,
            detail: blockersPassed
                ? 'No open blocking issues linked.'
                : `Blocked by ${openBlockers.length} unresolved issue(s).`,
        },
        {
            name: 'Verified Test / Scan Proof',
            passed: evidencePassed,
            detail: evidencePassed
                ? `${evidence.length} evidence artifact(s) recorded.`
                : 'Missing unit test or security scan evidence.',
        },
    ];

    const verdict = checks.every((c) => c.passed) ? 'PASS' : 'BLOCKED';
    const updatedAt = new Date().toISOString();
    const prevHash = existing?.auditHash ?? 'GENESIS';
    const auditHash = computeAuditHash(prevHash, `${issueKey}:${verdict}:${evidence.length}:${updatedAt}`);

    const failedControls = checks.filter((c) => !c.passed).map((c) => c.name);
    const prevHistory = Array.isArray(existing?.history) ? existing.history : [];

    const historyEntry = {
        verdict,
        auditHash,
        prevHash,
        updatedAt,
        evidenceCount: evidence.length,
        summary:
            verdict === 'PASS'
                ? `All ${checks.length} controls passed (${evidence.length} evidence item(s)).`
                : `Blocked on: ${failedControls.join(', ')}.`,
    };

    const history = [historyEntry, ...prevHistory].slice(0, MAX_HISTORY_ITEMS);

    const record = {
        issueKey,
        verdict,
        checks,
        policiesApplied: policies.map((p) => p.title),
        evidence,
        auditHash,
        updatedAt,
        history,
    };

    await kvs.set(`audit:${issueKey}`, record);
    return record;
}

resolver.define('getAudit', async ({ context }) => {
    const issueKey = context.extension.issue.key;
    const existing = await kvs.get(`audit:${issueKey}`);
    return existing ?? (await evaluateIssueCompliance(issueKey));
});

resolver.define('runAuditNow', async ({ context }) => {
    return await evaluateIssueCompliance(context.extension.issue.key);
});

resolver.define('seedSampleConfluencePolicy', async () => {
    const spacesRes = await api.asApp().requestConfluence(route`/wiki/api/v2/spaces?limit=1`);
    const spacesData = await spacesRes.json();
    const spaceId = spacesData.results?.[0]?.id;

    if (!spaceId) {
        return { created: false, message: 'No Confluence space found; using built-in SOP fallback.' };
    }

    const pageRes = await api.asApp().requestConfluence(route`/wiki/api/v2/pages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            spaceId,
            status: 'current',
            title: `SafeShip Release Compliance SOP (${Date.now().toString().slice(-4)})`,
            body: {
                representation: 'storage',
                value:
                    '<p><strong>Mandatory Production Release Controls (SOC2 / RBI / HIPAA):</strong></p>' +
                    '<ul><li>Segregation of Duties: Implementer and Reviewer/Reporter must be separate engineers.</li>' +
                    '<li>Zero unresolved blocking dependencies linked to the issue.</li>' +
                    '<li>Automated unit test or security scan evidence logged prior to release.</li></ul>',
            },
        }),
    });

    const page = await pageRes.json();
    if (page.id) {
        await api.asApp().requestConfluence(route`/wiki/rest/api/content/${page.id}/label`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify([{ prefix: 'global', name: 'compliance-policy' }]),
        });
    }

    return { created: true, title: page.title };
});

export async function onIssueUpdated(event) {
    const issueKey = event?.issue?.key;
    if (issueKey) {
        await evaluateIssueCompliance(issueKey);
    }
}

export async function checkReleaseGateAction(payload) {
    return await evaluateIssueCompliance(payload.issueKey.trim().toUpperCase());
}

export async function submitEvidenceAction(payload) {
    const issueKey = payload.issueKey.trim().toUpperCase();
    const existing =
        (await kvs.get(`audit:${issueKey}`)) ?? (await evaluateIssueCompliance(issueKey));

    existing.evidence.push({
        type: payload.evidenceType.trim(),
        summary: payload.evidenceSummary.trim().slice(0, 500),
        submittedAt: new Date().toISOString(),
    });

    await kvs.set(`audit:${issueKey}`, existing);
    const updated = await evaluateIssueCompliance(issueKey);

    await api.asApp().requestJira(route`/rest/api/3/issue/${issueKey}/comment`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            body: {
                type: 'doc',
                version: 1,
                content: [
                    {
                        type: 'paragraph',
                        content: [
                            {
                                type: 'text',
                                text: `[SafeShip Audit: ${updated.verdict}] Evidence (${payload.evidenceType}): ${payload.evidenceSummary.slice(0, 300)} | SHA-256: ${updated.auditHash}`,
                            },
                        ],
                    },
                ],
            },
        }),
    });

    return updated;
}

export async function validateReleaseGate(event) {
    const issueKey = event?.issue?.key;
    const targetStatus = event?.transition?.to?.name || 'Done';

    if (!issueKey) {
        return {
            result: false,
            errorMessage: 'SafeShip Gate: Missing issue key during workflow transition.',
        };
    }

    const record = await evaluateIssueCompliance(issueKey);

    if (record.verdict !== 'PASS') {
        const failedControls = record.checks
            .filter((c) => !c.passed)
            .map((c) => c.name)
            .join(', ');

        return {
            result: false,
            errorMessage:
                `SafeShip blocked transition to "${targetStatus}" for ${issueKey} (${record.verdict}, SHA-256: ${record.auditHash}). ` +
                `Failing controls: ${failedControls}. Resolve them in SafeShip Compliance Gate or via @SafeShip Auditor first.`,
        };
    }

    return { result: true };
}

export const handler = resolver.getDefinitions();
