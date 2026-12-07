import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import Layout from '@/components/layout/Layout';
import NotLinkedNotice from '@/components/caregiver/NotLinkedNotice';
import MedicationChart, { MedicineList } from '@/components/medication/MedicationChart';
import { EmptyState, ErrorState, LoadingState } from '@/components/admin/DataState';
import { useMyCaregiver, useMyPatients } from '@/hooks/data/useCaregiverData';
import { useMedications } from '@/hooks/data/useMedication';
import { fullName } from '@/lib/format';
import { cn } from '@/lib/utils';

/** One patient's medicines and the tick-box chart. */
const PatientChart: React.FC<{ patientId: string; myCaregiverId: string }> = ({ patientId, myCaregiverId }) => {
  const meds = useMedications(patientId);
  return (
    <div className="space-y-4">
      <section className="bg-white rounded-lg border p-4">
        <h2 className="font-semibold mb-2">Medicines</h2>
        {meds.isLoading ? <LoadingState /> : meds.error ? <ErrorState error={meds.error} onRetry={meds.refetch} /> : (
          <MedicineList meds={meds.data ?? []} emptyText="No medicines on this patient's chart." />
        )}
      </section>
      <section className="bg-white rounded-lg border p-4">
        <h2 className="font-semibold mb-1">Medication chart</h2>
        <p className="text-xs text-muted-foreground mb-3">
          Tap a box to tick a dose as given (or refused / not given, with a reason). If you forgot, you can still tick it up to 2 days later.
          You can sign the days you visit this patient. The office and the patient see the same chart.
        </p>
        <MedicationChart patientId={patientId} myCaregiverId={myCaregiverId} />
      </section>
    </div>
  );
};

/** Caregiver: the medication chart of each patient they look after. */
const CaregiverMedication: React.FC = () => {
  const me = useMyCaregiver();
  const patients = useMyPatients();
  const [chosen, setChosen] = useState<string | null>(null);

  const body = () => {
    if (me.isLoading || patients.isLoading) return <LoadingState />;
    if (me.error || patients.error) {
      return <div className="bg-white rounded-lg border"><ErrorState error={me.error ?? patients.error} onRetry={() => { me.refetch(); patients.refetch(); }} /></div>;
    }
    if (!me.data) return <NotLinkedNotice />;
    const list = (patients.data ?? []).filter((p) => p.status === 'active');
    if (list.length === 0) {
      return <div className="bg-white rounded-lg border"><EmptyState title="No patients yet" description="When the office books you visits, your patients' medication charts appear here." /></div>;
    }
    const current = list.find((p) => p.id === chosen) ?? list[0];
    return (
      <div className="space-y-4">
        <div className="flex flex-wrap gap-2" role="tablist" aria-label="Patient">
          {list.map((p) => (
            <button
              key={p.id}
              type="button"
              role="tab"
              aria-selected={p.id === current.id}
              onClick={() => setChosen(p.id)}
              className={cn('rounded-full border px-3 py-1.5 text-sm font-medium', p.id === current.id ? 'bg-primary text-primary-foreground border-primary' : 'bg-white hover:bg-gray-50')}
            >
              {fullName(p)}
            </button>
          ))}
        </div>
        <p className="text-sm">
          <Link to={`/caregiver/patients/${current.id}`} className="text-primary font-medium hover:underline">Open {fullName(current)}'s details</Link>
        </p>
        <PatientChart key={current.id} patientId={current.id} myCaregiverId={me.data.id} />
      </div>
    );
  };

  return <Layout title="Medication" role="caregiver">{body()}</Layout>;
};

export default CaregiverMedication;
