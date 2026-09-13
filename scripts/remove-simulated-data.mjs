import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../server/src/generated/prisma/client.js';

const connectionString = process.env.DATABASE_URL;
if (!connectionString) throw new Error('DATABASE_URL is not set.');

const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString }) });

async function main() {
  const result = await prisma.$transaction(async tx => {
    const simulatedCampaignLeads = await tx.campaignLead.findMany({
      where: { isSimulated: true },
      select: { id: true, leadId: true, campaignId: true, generationJobId: true },
    });
    const simulatedJobs = await tx.generationJob.findMany({
      where: { isSimulated: true },
      select: { id: true, campaignId: true },
    });

    const campaignLeadIds = simulatedCampaignLeads.map(row => row.id);
    const leadIds = [...new Set(simulatedCampaignLeads.map(row => row.leadId))];
    const jobIds = [...new Set([
      ...simulatedJobs.map(row => row.id),
      ...simulatedCampaignLeads.flatMap(row => row.generationJobId ? [row.generationJobId] : []),
    ])];
    const campaignIds = [...new Set([
      ...simulatedCampaignLeads.map(row => row.campaignId),
      ...simulatedJobs.map(row => row.campaignId),
    ])];

    const relatedSignals = campaignLeadIds.length
      ? await tx.learningSignal.findMany({
          where: { campaignLeadId: { in: campaignLeadIds } },
          select: { insightId: true },
        })
      : [];
    const insightIds = [...new Set(relatedSignals.flatMap(row => row.insightId ? [row.insightId] : []))];

    const signals = campaignLeadIds.length
      ? await tx.learningSignal.deleteMany({ where: { campaignLeadId: { in: campaignLeadIds } } })
      : { count: 0 };

    const usage = await tx.aiUsageLog.deleteMany({
      where: {
        OR: [
          { provider: 'mock' },
          ...(campaignLeadIds.length ? [{ campaignLeadId: { in: campaignLeadIds } }] : []),
          ...(jobIds.length ? [{ jobId: { in: jobIds } }] : []),
        ],
      },
    });

    const campaignLeads = await tx.campaignLead.deleteMany({ where: { isSimulated: true } });
    const jobs = await tx.generationJob.deleteMany({ where: { isSimulated: true } });

    const leads = leadIds.length
      ? await tx.lead.deleteMany({
          where: {
            id: { in: leadIds },
            campaignLeads: { none: {} },
            OR: [
              { companyName: { startsWith: '[SIMULATED]' } },
              { website: { endsWith: '.simulated.invalid' } },
            ],
          },
        })
      : { count: 0 };

    const insights = insightIds.length
      ? await tx.learningInsight.deleteMany({
          where: { id: { in: insightIds }, signals: { none: {} } },
        })
      : { count: 0 };

    const campaigns = campaignIds.length
      ? await tx.campaign.updateMany({
          where: {
            id: { in: campaignIds },
            status: { not: 'ARCHIVED' },
            campaignLeads: { none: {} },
          },
          data: { status: 'READY' },
        })
      : { count: 0 };

    const disabledConnectors = await tx.sourceConnector.updateMany({
      where: { provider: { notIn: ['WEB_SEARCH', 'MAPS_BUSINESS_DATABASE'] }, status: 'ACTIVE' },
      data: { status: 'INACTIVE' },
    });
    const enabledWebSearch = await tx.sourceConnector.updateMany({
      where: { provider: 'WEB_SEARCH' },
      data: {
        status: 'ACTIVE',
        config: { maxResultsPerQuery: 10, maxResultsPerRun: 50, maxSearchCalls: 5 },
        lastErrorAt: null,
        lastErrorMessage: null,
      },
    });

    return {
      campaignLeads: campaignLeads.count,
      leads: leads.count,
      jobs: jobs.count,
      usageLogs: usage.count,
      learningSignals: signals.count,
      learningInsights: insights.count,
      campaignsReset: campaigns.count,
      unsupportedConnectorsDisabled: disabledConnectors.count,
      webSearchConnectorsEnabled: enabledWebSearch.count,
    };
  });

  console.log(JSON.stringify(result, null, 2));
}

main()
  .catch(error => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
