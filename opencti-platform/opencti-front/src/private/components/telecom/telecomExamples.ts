export type ContextItem = 'source' | 'resource' | 'activity';
export type ExampleId = 'radio-review' | 'attach-storm';

interface TelecomExample {
  title: string;
  kind: string;
  boundary: string;
  purpose: string;
  context: Record<ContextItem, { label: string; title: string; facts: [string, string][] }>;
  evidence: { title: string; description: string; boundary: string; row?: string };
  questions: string[];
  knowledge?: {
    id: string;
    title: string;
    url: string;
    summary: string;
    detection: string;
    mitigation: string;
  };
  records?: { type: string; id: string; description: string }[];
}

// Presentation data, never an import or an API contract. The richer example is
// a bounded snapshot of the lab CSV and native records inspected on 2026-11-03.
// Its FiGHT reference is manually selected; no alert-to-technique link is asserted.
export const telecomExamples: Record<ExampleId, TelecomExample> = {
  'radio-review': {
    title: 'Radio activity review',
    kind: 'Constructed layout example',
    boundary: 'Constructed example. These records are not imported platform data.',
    purpose: 'Examine what was recorded, where identifiers apply and which associations remain unknown.',
    context: {
      source: { label: 'Source evidence', title: 'Demo source A', facts: [['Evidence kind', 'Constructed example'], ['Identifier scope', 'demo-source'], ['Stored record', 'Not imported']] },
      resource: { label: 'Recorded resource', title: 'Cell label 7', facts: [['Local identifier', '7'], ['Identifier scope', 'demo-source'], ['Global identity', 'Unknown'], ['DU association', 'Unknown']] },
      activity: { label: 'Reported activity', title: 'Connection attempts', facts: [['Activity', 'Repeated connection attempts'], ['Event time', 'Unknown'], ['Technique attribution', 'Not assessed']] },
    },
    evidence: {
      title: 'Demo source A',
      description: 'This constructed example records a local cell label and a description of connection attempts. It provides no verified global asset identity, DU association or event timestamp.',
      boundary: 'No source file, dataset row or testbed observation is represented by this preview. Stored investigations will need independently traceable evidence.',
    },
    questions: ['Which resource is identified by this source?', 'What evidence supports the reported activity?', 'Which identities, times and associations remain unknown?'],
  },
  'attach-storm': {
    title: 'Attach-storm alert',
    kind: 'Connector sample snapshot',
    boundary: 'Lab sample and stored-record snapshot, checked 3 November 2026. This view is not a live query or model-generated result.',
    purpose: 'Review a detector-reported alert, inspect its recorded context and compare a separately selected FiGHT reference.',
    context: {
      source: {
        label: 'Source evidence', title: 'Testbed CSV · row 4',
        facts: [['Evidence kind', 'Lab sample CSV, not live testbed telemetry'], ['Source', 'SHIELD-6G Testbed (lab)'], ['Locator', 'testbed-data/alerts.csv · line 4 (header is line 1)'], ['Probe', 'xapp-anomaly'], ['Snapshot checked', '3 November 2026']],
      },
      resource: {
        label: 'Recorded resource', title: 'cell-02',
        facts: [['Cell label', 'cell-02'], ['Identifier scope', 'SHIELD-6G lab connector'], ['Stored type', 'System'], ['Global cell identity / PLMN', 'Not supplied'], ['DU association', 'Not supplied']],
      },
      activity: {
        label: 'Detector report', title: 'Attach-storm alert',
        facts: [['Reported alert', 'Abnormal attach storm from UE group'], ['Timestamp', '14 October 2026, 09:07:00 UTC'], ['Source IP', '198.51.100.7 (sample address)'], ['Reported severity', 'Medium (CSV label, not confidence)'], ['Request count / duration', 'Not supplied'], ['Technique attribution', 'Not established']],
      },
    },
    evidence: {
      title: 'Lab CSV alert and native Sighting',
      description: 'The CSV reports an attach-storm alert from xapp-anomaly at cell-02. A stored Sighting connects the IP Indicator to the cell System at the same timestamp. This does not identify individual UEs or establish the attack mechanism.',
      row: 'timestamp,probe,cell_id,src_ip,alert,severity\n2026-10-14T09:07:00Z,xapp-anomaly,cell-02,198.51.100.7,Abnormal attach storm from UE group,medium',
      boundary: 'This is a lab sample, not a measured incident. No request count, measurement window, baseline, UE-to-IP binding, AMF impact or DU association is supplied. The native Indicator is currently named by its IP; the alert wording and severity shown here come from the CSV. Sighting count 1 represents a stored sighting, not one attach request.',
    },
    questions: ['What did the detector report, and which source row supports it?', 'What rate, time window and UE identity evidence would support comparison with the FiGHT reference?', 'Is there evidence of core-network service impact? This sample does not supply it.'],
    knowledge: {
      id: 'FGT1498.501',
      title: 'Flooding Core Network Component',
      url: 'https://fight.mitre.org/techniques/FGT1498.501/',
      summary: 'FiGHT describes excessive signalling that can overload core-network functions, including repeated attach requests. This is a reference to compare with the report, not a confirmed explanation of this alert.',
      detection: 'The imported knowledge suggests examining NAS/RRC firewall metadata, gNB or core logs, and connection activity. The sample supplies none of those supporting measurements.',
      mitigation: 'The imported technique has a mitigates relationship from “Screen Signaling And User Plane Messages”. This is knowledge-base guidance, not a response applied to this sample.',
    },
    records: [
      { type: 'Indicator', id: 'indicator--3ae0b0a2-7289-5fda-8a85-02d057ba0968', description: "Stored pattern: [ipv4-addr:value = '198.51.100.7']. Name: 198.51.100.7." },
      { type: 'System (Identity)', id: 'identity--23dbf1be-1dc8-58d4-9d39-a3a1463b6b3b', description: 'cell-02 · Testbed RAN cell. The connector label does not establish a global cell identity.' },
      { type: 'Sighting', id: 'sighting--f1248f79-d996-50b6-9094-e6ed892351b4', description: 'Indicator sighted at cell-02 · 14 October 2026, 09:07:00 UTC · xapp-anomaly on cell-02 · stored count 1.' },
    ],
  },
};
