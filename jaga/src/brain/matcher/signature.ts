import type { Signature } from '../../../../shared/src/contracts.ts';

export function sameSignature(left: Signature, right: Signature) {
  return left.change_correlation === right.change_correlation
    && equalList(left.resource_flags, right.resource_flags)
    && equalList(left.dependency_down, right.dependency_down);
}

function equalList(left: string[], right: string[]) {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

export function confirmationChecks(signature: Signature) {
  return [signature.change_correlation, ...signature.resource_flags, ...signature.dependency_down];
}
