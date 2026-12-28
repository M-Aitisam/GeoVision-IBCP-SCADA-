// packages/dashboard/src/app/admin/components/SectionTitle.tsx
//
// A heading that splits a dashboard into parts (land conditions, operations).
export default function SectionTitle({ title, description }: { title: string; description?: string }) {
  return (
    <div className="flex items-end gap-3 border-b border-line-subtle pb-2 pt-4">
      <div>
        <h2 className="text-lg font-semibold tracking-tight text-content">{title}</h2>
        {description && <p className="mt-0.5 text-caption text-content-muted">{description}</p>}
      </div>
    </div>
  )
}
