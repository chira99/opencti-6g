import React, { useState } from 'react';
import { Link, Navigate } from 'react-router';
import { Box } from '@mui/material';
import { useTheme } from '@mui/styles';
import { Button, Paper, Tabs, TabsContent, TabsList, TabsTrigger, Text } from '@filigran/design-system';
import { ArrowForwardOutlined, HubOutlined, SchemaOutlined, SourceOutlined } from '@mui/icons-material';
import { useFormatter } from '../../../components/i18n';
import type { Theme } from '../../../components/Theme';
import Security from '../../../utils/Security';
import { KNOWLEDGE } from '../../../utils/hooks/useGranted';
import useConnectedDocumentModifier from '../../../utils/hooks/useConnectedDocumentModifier';
import { telecomExamples, type ContextItem, type ExampleId } from './telecomExamples';

const TelecomWorkspaceContent = () => {
  const { t_i18n } = useFormatter();
  const theme = useTheme<Theme>();
  const { setTitle } = useConnectedDocumentModifier();
  setTitle(t_i18n('Telecom Workspace'));
  const [exampleId, setExampleId] = useState<ExampleId>('radio-review');
  const [selected, setSelected] = useState<ContextItem>('resource');
  const [activeTab, setActiveTab] = useState('investigation');
  const example = telecomExamples[exampleId];
  const contextItems = example.context;
  const item = contextItems[selected];
  const muted = { color: theme.palette.text.secondary };
  const headingStyle = { margin: 0 };
  const panelStyle = { minWidth: 0, height: '100%' };

  const contextButton = (key: ContextItem, icon: React.ReactNode) => (
    <Box sx={{ display: 'grid', justifyItems: 'center', gap: 1.5, minWidth: 0 }}>
      <Box sx={{ color: selected === key ? 'primary.main' : 'text.secondary' }}>{icon}</Box>
      <Button
        priority={selected === key ? 'primary' : 'secondary'}
        aria-pressed={selected === key}
        onClick={() => setSelected(key)}
        style={{ maxWidth: '100%', whiteSpace: 'normal', overflowWrap: 'anywhere', height: 'auto', minHeight: 36 }}
      >
        {t_i18n(contextItems[key].title)}
      </Button>
      <Text variant="content-caption" style={muted}>{t_i18n(contextItems[key].label)}</Text>
    </Box>
  );

  const selectionDetails = (
    <Paper padding={24} style={panelStyle}>
      <Box sx={{ display: 'grid', gap: 3 }}>
        <Box>
          <Text variant="content-caption" style={muted}>{t_i18n('Selected context')}</Text>
          <Text as="h2" variant="title-sm" style={headingStyle}>{t_i18n(item.title)}</Text>
        </Box>
        <Box component="dl" sx={{ m: 0, display: 'grid', gap: 2.5 }}>
          {item.facts.map(([label, value]) => (
            <Box key={label}>
              <Text as="dt" variant="content-caption" style={muted}>{t_i18n(label)}</Text>
              <Text as="dd" variant="content-base" style={{ margin: 0 }}>{t_i18n(value)}</Text>
            </Box>
          ))}
        </Box>
        <Box sx={{ borderTop: 1, borderColor: 'divider', pt: 2 }}>
          <Text variant="content-compact" style={muted}>
            {t_i18n('A local label identifies a record within its source. It does not establish a global asset identity.')}
          </Text>
        </Box>
        {activeTab !== 'evidence' && (
          <Button priority="secondary" onClick={() => setActiveTab('evidence')}>
            {t_i18n('View supporting evidence')}
          </Button>
        )}
      </Box>
    </Paper>
  );

  return (
    <Box data-testid="telecom-workspace" sx={{ display: 'grid', gap: 3, pb: 3, maxWidth: 1800, mx: 'auto' }}>
      <Box sx={{ display: 'flex', justifyContent: 'space-between', gap: 3, alignItems: 'center', flexWrap: 'wrap' }}>
        <Box>
          <Text variant="content-caption" style={muted}>{t_i18n('6G CTI research platform')}</Text>
          <Text as="h1" variant="title-xl" style={headingStyle}>{t_i18n('Telecom Workspace')}</Text>
          <Text variant="content-base" style={muted}>{t_i18n('Bring network context, source evidence and threat intelligence into one investigation.')}</Text>
        </Box>
        <Button asChild priority="secondary"><Link to="/dashboard/events/incidents">{t_i18n('Browse stored incidents')}</Link></Button>
      </Box>

      <Box sx={{ display: 'grid', gap: 2, borderBottom: 1, borderColor: 'divider', pb: 2 }}>
        <Text variant="content-compact-bold">{t_i18n('Demonstration entries')}</Text>
        <Box role="group" aria-label={t_i18n('Choose a demonstration entry')} sx={{ display: 'flex', gap: 2, flexWrap: 'wrap' }}>
          {(Object.entries(telecomExamples) as [ExampleId, typeof example][]).map(([id, entry]) => (
            <Button
              key={id}
              priority={exampleId === id ? 'primary' : 'secondary'}
              aria-pressed={exampleId === id}
              onClick={() => {
                setExampleId(id);
                setSelected('resource');
                setActiveTab('investigation');
              }}
            >
              {t_i18n(entry.title)}
            </Button>
          ))}
        </Box>
        <Text variant="content-compact" style={muted}>{t_i18n(example.boundary)}</Text>
      </Box>

      <Tabs value={activeTab} onValueChange={setActiveTab}>
        <TabsList aria-label={t_i18n('Telecom Workspace views')}>
          <TabsTrigger value="investigation">{t_i18n('Investigation')}</TabsTrigger>
          <TabsTrigger value="evidence">{t_i18n('Evidence')}</TabsTrigger>
          <TabsTrigger value="mapping">{t_i18n('STIX mapping')}</TabsTrigger>
        </TabsList>

        <TabsContent value="investigation">
          <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', lg: '240px minmax(0, 1fr) 280px' }, gap: 3, mt: 3 }}>
            <Paper padding={24} style={panelStyle}>
              <Box sx={{ display: 'grid', gap: 3 }}>
                <Text as="h2" variant="title-sm" style={headingStyle}>{t_i18n('Investigation')}</Text>
                <Box sx={{ borderLeft: 3, borderColor: 'primary.main', pl: 2 }}>
                  <Text variant="content-base-bold">{t_i18n(example.title)}</Text>
                  <Text variant="content-compact" style={muted}>{t_i18n(example.kind)}</Text>
                </Box>
                <Text variant="content-compact" style={muted}>
                  {t_i18n(example.purpose)}
                </Text>
                <Box sx={{ display: 'grid', gap: 1, borderTop: 1, borderColor: 'divider', pt: 2 }}>
                  <Text variant="content-caption" style={muted}>{t_i18n('Explore platform knowledge')}</Text>
                  <Button asChild priority="tertiary"><Link to="/dashboard/observations/infrastructures">{t_i18n('Infrastructure')}</Link></Button>
                  <Button asChild priority="tertiary"><Link to="/dashboard/techniques/attack_patterns">{t_i18n('Attack patterns')}</Link></Button>
                </Box>
              </Box>
            </Paper>

            <Box sx={{ display: 'grid', gap: 3, minWidth: 0 }}>
              <Paper padding={24}>
                <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 2 }}>
                  <Text as="h2" variant="title-sm" style={headingStyle}>{t_i18n('Evidence context')}</Text>
                  <Text variant="content-caption" style={muted}>{t_i18n('Select an item to inspect it')}</Text>
                </Box>
                <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', md: 'minmax(0, 1fr) auto minmax(0, 1fr) auto minmax(0, 1fr)' }, alignItems: 'center', gap: 2, py: 6 }}>
                  {contextButton('source', <SourceOutlined />)}
                  <ArrowForwardOutlined aria-label={t_i18n('Source records')} sx={{ color: 'text.secondary', justifySelf: 'center', transform: { xs: 'rotate(90deg)', md: 'none' } }} />
                  {contextButton('resource', <HubOutlined />)}
                  <ArrowForwardOutlined aria-label={t_i18n('Source mentions')} sx={{ color: 'text.secondary', justifySelf: 'center', transform: { xs: 'rotate(90deg)', md: 'none' } }} />
                  {contextButton('activity', <SchemaOutlined />)}
                </Box>
                <Text variant="content-compact" style={muted}>
                  {t_i18n('The diagram illustrates evidence associations. It does not assert physical topology or a causal relationship.')}
                </Text>
              </Paper>
              {example.knowledge && (
                <Paper padding={24}>
                  <Box sx={{ display: 'grid', gap: 2 }}>
                    <Text as="h2" variant="title-sm" style={headingStyle}>{t_i18n('FiGHT knowledge alongside the alert')}</Text>
                    <Text variant="content-base-bold">{example.knowledge.id} · {t_i18n(example.knowledge.title)}</Text>
                    <Text variant="content-caption" style={muted}>{t_i18n('Manually selected reference · imported status: theoretical · no stored alert-to-technique link')}</Text>
                    <Text variant="content-base">{t_i18n(example.knowledge.summary)}</Text>
                    <Text variant="content-compact" style={muted}>{t_i18n(example.knowledge.detection)}</Text>
                    <Text variant="content-compact" style={muted}>{t_i18n(example.knowledge.mitigation)}</Text>
                    <Button asChild priority="secondary" style={{ maxWidth: '100%', whiteSpace: 'normal', overflowWrap: 'anywhere', height: 'auto', minHeight: 36 }}>
                      <a href={example.knowledge.url} target="_blank" rel="noopener noreferrer">{t_i18n('Read the FiGHT technique (opens in a new tab)')}</a>
                    </Button>
                  </Box>
                </Paper>
              )}
              <Paper padding={24}>
                <Text as="h2" variant="title-sm" style={headingStyle}>{t_i18n('Questions to resolve')}</Text>
                <Box component="ul" sx={{ pl: 2, mb: 0, display: 'grid', gap: 2 }}>
                  {example.questions.map((question) => <li key={question}><Text variant="content-base">{t_i18n(question)}</Text></li>)}
                </Box>
              </Paper>
            </Box>
            {selectionDetails}
          </Box>
        </TabsContent>

        <TabsContent value="evidence">
          <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', lg: 'minmax(0, 2fr) minmax(280px, 1fr)' }, gap: 3, mt: 3 }}>
            <Paper padding={24}>
              <Box sx={{ display: 'grid', gap: 3 }}>
                <Text as="h2" variant="title-sm" style={headingStyle}>{t_i18n('Source evidence')}</Text>
                <Text variant="content-base">{t_i18n(example.evidence.title)}</Text>
                <Text variant="content-base" style={muted}>
                  {t_i18n(example.evidence.description)}
                </Text>
                {example.evidence.row && (
                  <Box component="pre" sx={{ m: 0, p: 2, bgcolor: 'background.default', border: 1, borderColor: 'divider', borderRadius: 1, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', fontSize: 13 }}>
                    {example.evidence.row}
                  </Box>
                )}
                <Box sx={{ borderTop: 1, borderColor: 'divider', pt: 3 }}>
                  <Text variant="content-compact-bold">{t_i18n('Evidence boundary')}</Text>
                  <Text variant="content-base" style={muted}>
                    {t_i18n(example.evidence.boundary)}
                  </Text>
                </Box>
                <Button priority="secondary" onClick={() => setActiveTab('investigation')}>{t_i18n('Back to investigation')}</Button>
              </Box>
            </Paper>
            {selectionDetails}
          </Box>
        </TabsContent>

        <TabsContent value="mapping">
          {example.records ? (
            <Paper padding={32} style={{ marginTop: theme.spacing(3) }}>
              <Box sx={{ display: 'grid', gap: 3 }}>
                <Text as="h2" variant="title-sm" style={headingStyle}>{t_i18n('Existing native records · snapshot')}</Text>
                <Text variant="content-base" style={muted}>{t_i18n('These identifiers were read from the existing Community platform on 3 November 2026. They show the native connector representation, not output from the revised model. No Incident record or alert-to-FiGHT relationship is represented.')}</Text>
                {example.records.map((record) => (
                  <Box key={record.id} sx={{ display: 'grid', gap: 1, borderLeft: 3, borderColor: 'primary.main', pl: 2, minWidth: 0 }}>
                    <Text variant="content-base-bold">{record.type}</Text>
                    <Text variant="content-compact" style={{ overflowWrap: 'anywhere' }}>{record.id}</Text>
                    <Text variant="content-base" style={muted}>{t_i18n(record.description)}</Text>
                  </Box>
                ))}
                <Box sx={{ borderTop: 1, borderColor: 'divider', pt: 3 }}>
                  <Text variant="content-base-bold">{t_i18n('Revised-model mapping: pending implementation')}</Text>
                  <Text variant="content-base" style={muted}>{t_i18n('Typed telecom context, source-to-object mapping lineage and verified export still need the agreed model and integration. This snapshot does not demonstrate them.')}</Text>
                </Box>
                <Button priority="secondary" onClick={() => setActiveTab('evidence')}>{t_i18n('Review evidence')}</Button>
              </Box>
            </Paper>
          ) : (
            <Paper padding={32} style={{ marginTop: theme.spacing(3) }}>
              <Box sx={{ display: 'grid', gap: 3, justifyItems: 'start', maxWidth: 800 }}>
                <SchemaOutlined sx={{ color: 'text.secondary' }} />
                <Text as="h2" variant="title-sm" style={headingStyle}>{t_i18n('No stored mapping available')}</Text>
                <Text variant="content-base" style={muted}>
                  {t_i18n('A verified mapping will connect source evidence to generated STIX objects, their stored identifiers and the platform export.')}
                </Text>
                <Box component="ol" sx={{ m: 0, pl: 2, display: 'grid', gap: 2 }}>
                  <li><Text variant="content-base">{t_i18n('Source record and mapping version')}</Text></li>
                  <li><Text variant="content-base">{t_i18n('Generated objects and relationships')}</Text></li>
                  <li><Text variant="content-base">{t_i18n('Stored records and exported STIX')}</Text></li>
                </Box>
                <Text variant="content-compact" style={muted}>{t_i18n('The data model is under revision. This preview does not demonstrate model implementation.')}</Text>
                <Button priority="secondary" onClick={() => setActiveTab('evidence')}>{t_i18n('Review evidence')}</Button>
              </Box>
            </Paper>
          )}
        </TabsContent>
      </Tabs>
    </Box>
  );
};

const TelecomWorkspace = () => (
  <Security needs={[KNOWLEDGE]} placeholder={<Navigate to="/dashboard" replace={true} />}>
    <TelecomWorkspaceContent />
  </Security>
);

export default TelecomWorkspace;
