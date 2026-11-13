import { describeHidden, evidenceParts, type EvidenceOptions, type EvidencePart } from '../../shared/evidenceText'

/** The pieces of a text drawn: ordinary text as it is, each hidden character as its mark (⟨RLO⟩) with a tooltip that says what it is. */
export function renderParts(parts: EvidencePart[]) {
  return parts.map((p, i) =>
    'text' in p ? (
      p.text
    ) : (
      <span key={i} className="hidch" title={describeHidden(p.hidden)}>
        {p.mark}
      </span>
    )
  )
}

/**
 * Text from the evidence, shown as it is stored: characters that are invisible or that change the reading direction are drawn as marks
 * (see shared/evidenceText.ts), and the text is isolated left to right, so it cannot reorder the text around it.
 */
export function EvidenceText({ value, keepLayout }: { value: string | undefined | null } & EvidenceOptions) {
  if (!value) return null
  return <bdi dir="ltr">{renderParts(evidenceParts(value, { keepLayout }))}</bdi>
}
