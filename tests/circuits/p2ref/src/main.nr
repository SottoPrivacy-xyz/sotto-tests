// Poseidon2 reference for the differential vectors (packages/client/scripts/poseidon2-vectors.ts). Test helper only:
// it is executed (witness generation), never proved or deployed. The three functions are copied verbatim from
// noir/vault/src/main.nr, so the vectors come from exactly the code the vault circuit runs.
use poseidon::poseidon2::Poseidon2;

/// inputs per execution (the script sends batches of this size)
global B: u32 = 250;

fn p2_2(a: Field, b: Field) -> Field {
    Poseidon2::hash([a, b], 2)
}

fn p2_3(a: Field, b: Field, c: Field) -> Field {
    Poseidon2::hash([a, b, c], 3)
}

fn commitment(amount: Field, pubkey: Field, blinding: Field, asset: Field) -> Field {
    p2_3(amount, pubkey, p2_2(blinding, asset))
}

/// x[k][i] = k-th input of item i; returns (hash2(x0, x1), hash3(x0, x1, x2), commitment(x0, x1, x2, x3)) per item
fn main(x: [[Field; B]; 4]) -> pub ([Field; B], [Field; B], [Field; B]) {
    let mut h2 = [0; B];
    let mut h3 = [0; B];
    let mut c = [0; B];
    for i in 0..B {
        h2[i] = p2_2(x[0][i], x[1][i]);
        h3[i] = p2_3(x[0][i], x[1][i], x[2][i]);
        c[i] = commitment(x[0][i], x[1][i], x[2][i], x[3][i]);
    }
    (h2, h3, c)
}
