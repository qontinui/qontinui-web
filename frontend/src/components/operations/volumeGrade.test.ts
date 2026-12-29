import { describe, expect, it } from "vitest";
import type { VolumeReading } from "./types";
import { gradeVolume, inodeText } from "./volumeGrade";

const GIB = 1024 ** 3;

const disk = (over: Partial<VolumeReading> = {}): VolumeReading => ({
  volume: "/",
  total_bytes: 1000 * GIB,
  free_bytes: 500 * GIB,
  observed_at: null,
  ...over,
});

const temp = (over: Partial<VolumeReading> = {}): VolumeReading =>
  disk({ volume: "/tmp", purpose: "temp", projected_danger: false, ...over });

describe("gradeVolume", () => {
  it("takes the worse of the two grades and names it", () => {
    expect(gradeVolume(disk({ inode_grade: "ok" }))).toMatchObject({
      worst: "ok",
      lowOn: null,
    });
    expect(gradeVolume(disk({ inode_grade: "warn" }))).toMatchObject({
      worst: "warn",
      lowOn: "Low on inodes",
    });
    expect(
      gradeVolume(disk({ free_bytes: GIB, inode_grade: "warn" }))
    ).toMatchObject({ worst: "critical", lowOn: "Low on space and inodes" });
    expect(
      gradeVolume(disk({ free_bytes: 50 * GIB, inode_grade: "breach" })).worst
    ).toBe("critical");
    expect(gradeVolume(disk({ free_bytes: GIB, inode_grade: "ok" }))).toEqual({
      bytes: "critical",
      inodes: "ok",
      worst: "critical",
      lowOn: "Low on space",
    });
  });

  it("keeps an unread inode count from changing the byte grade", () => {
    for (const inode_grade of ["unknown", undefined] as const) {
      expect(gradeVolume(disk({ inode_grade }))).toMatchObject({
        inodes: null,
        worst: "ok",
        lowOn: null,
      });
    }
  });

  it("never turns unread bytes green on healthy inodes", () => {
    const unread = { total_bytes: Number.NaN, free_bytes: Number.NaN };
    expect(
      gradeVolume(disk({ ...unread, inode_grade: "ok" })).worst
    ).toBeNull();
    // An unread temp mount stays unknown even beside a stray verdict.
    expect(gradeVolume(temp(unread)).bytes).toBeNull();
  });

  it("never calls a read-only volume low on space", () => {
    const full = { free_bytes: 0, inode_grade: "ok" } as const;
    expect(gradeVolume(disk({ ...full, read_only: true }))).toEqual({
      bytes: "ok",
      inodes: "ok",
      worst: "ok",
      lowOn: null,
    });
    for (const read_only of [false, null]) {
      expect(gradeVolume(disk({ ...full, read_only })).lowOn).toBe(
        "Low on space"
      );
    }
  });

  it("grades a temp mount's bytes by coord's verdict, not the disk bands", () => {
    const small = { total_bytes: 4 * GIB, free_bytes: 3 * GIB };
    expect(gradeVolume(disk(small)).bytes).toBe("critical");
    expect(gradeVolume(temp(small)).bytes).toBe("ok");
    expect(gradeVolume(temp({ projected_danger: true })).bytes).toBe(
      "critical"
    );
    expect(gradeVolume(temp({ projected_danger: null })).bytes).toBeNull();
  });

  it("grades a small disk's bytes by coord's verdict, not the disk bands", () => {
    const esp = (over: Partial<VolumeReading>) =>
      gradeVolume(disk({ total_bytes: GIB, free_bytes: 0.9 * GIB, ...over }))
        .bytes;
    const danger_bar = "scaled_floor";
    expect(esp({ danger_bar, projected_danger: false })).toBe("ok");
    expect(esp({ danger_bar, projected_danger: true })).toBe("critical");
    expect(
      esp({ danger_bar: "read_only_unknown", projected_danger: null })
    ).toBeNull();
    // A full-size disk keeps the bands whatever coord's verdict is.
    expect(esp({ danger_bar: "reserve", projected_danger: false })).toBe(
      "critical"
    );
  });
});

describe("inodeText", () => {
  it("states the use", () => {
    expect(
      inodeText(
        disk({
          inode_grade: "breach",
          inodes_pct_used: 99.9,
          inodes_free: 782,
          inodes_total: 1_048_576,
        })
      )
    ).toBe("Inodes 99.9% used (782 of 1,048,576 free)");
  });

  it("gives the reason for an unknown reading", () => {
    const withReason = (inodes_unknown_reason: string | null) =>
      inodeText(disk({ inode_grade: "unknown", inodes_unknown_reason }));
    expect(withReason("mount_unresolved")).toBe(
      "Inodes unknown: the runner could not tell which mount holds this path"
    );
    expect(withReason("a sentence from coord")).toBe(
      "Inodes unknown: a sentence from coord"
    );
    expect(withReason(null)).toBe("Inodes unknown: no reading was sent");
    expect(inodeText(disk({ inodes_unknown_reason: "/home/x" }), false)).toBe(
      "Inodes unknown"
    );
  });
});
