import React from 'react';
import Layout from '@/components/layout/Layout';
import MyEventsView from '@/components/events/MyEventsView';

/** Events the office invited me to: answer Going or Can't go. */
const PatientEvents: React.FC = () => (
  <Layout title="Events" role="patient">
    <p className="text-sm text-muted-foreground mb-4">Coffee mornings, information sessions and other events from your agency. Let the office know if you can come.</p>
    <MyEventsView />
  </Layout>
);

export default PatientEvents;
