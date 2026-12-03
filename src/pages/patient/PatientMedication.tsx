import React from 'react';
import Layout from '@/components/layout/Layout';
import NotLinkedNotice from '@/components/caregiver/NotLinkedNotice';
import MedicationChart, { MedicineList } from '@/components/medication/MedicationChart';
import { ErrorState, LoadingState } from '@/components/admin/DataState';
import { useMyPatient } from '@/hooks/data/usePatientData';
import { useMedications } from '@/hooks/data/useMedication';

/** The patient's medicines and the chart carers sign at each visit. */
const PatientMedication: React.FC = () => {
  const me = useMyPatient();
  const meds = useMedications(me.data?.id);

  const body = () => {
    if (me.isLoading) return <LoadingState />;
    if (me.error) return <div className="bg-white rounded-lg border"><ErrorState error={me.error} onRetry={me.refetch} /></div>;
    if (!me.data) return <NotLinkedNotice who="patient" />;
    return (
      <div className="space-y-6">
        <section className="bg-white rounded-lg border p-4">
          <h2 className="font-semibold mb-1">Medicines</h2>
          <p className="text-xs text-muted-foreground mb-2">The office keeps this list up to date from your GP or pharmacy. If something has changed, send a request or message the office.</p>
          {meds.isLoading ? <LoadingState /> : meds.error ? <ErrorState error={meds.error} onRetry={meds.refetch} /> : (
            <MedicineList meds={meds.data ?? []} emptyText="No medicines on your chart. Your carers don't help with medication at the moment." />
          )}
        </section>
        <section className="bg-white rounded-lg border p-4">
          <h2 className="font-semibold mb-1">Medication chart</h2>
          <p className="text-xs text-muted-foreground mb-3">Each dose your carer gave, with the time and their name. A dose that was refused or not given has the reason.</p>
          <MedicationChart patientId={me.data.id} />
        </section>
      </div>
    );
  };

  return <Layout title="Medication" role="patient">{body()}</Layout>;
};

export default PatientMedication;
