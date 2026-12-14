export type FacilityType = 'workshop' | 'library' | 'laboratory' | 'studio';

export interface FacilityStationSemantics {
  readonly station: string;
  readonly activity: string;
}

const WORKSHOP_STATION_SEMANTICS: FacilityStationSemantics = {
  station: '施工工位',
  activity: '干活',
};

const RESEARCH_STATION_SEMANTICS: FacilityStationSemantics = {
  station: '调研工位',
  activity: '调研',
};

const WRITING_STATION_SEMANTICS: FacilityStationSemantics = {
  station: '写作工位',
  activity: '写作',
};

const TEACHING_STATION_SEMANTICS: FacilityStationSemantics = {
  station: '教学工位',
  activity: '教学',
};

const TESTING_STATION_SEMANTICS: FacilityStationSemantics = {
  station: '测试工位',
  activity: '测试',
};

const REVIEW_STATION_SEMANTICS: FacilityStationSemantics = {
  station: '评审工位',
  activity: '评审',
};

const DESIGN_STATION_SEMANTICS: FacilityStationSemantics = {
  station: '设计工位',
  activity: '设计',
};

const ART_STATION_SEMANTICS: FacilityStationSemantics = {
  station: '美术工位',
  activity: '美术',
};

export function facilityTypeForKind(kind?: string): FacilityType {
  switch (kind) {
    case 'research':
    case 'writing':
    case 'teaching':
      return 'library';
    case 'test':
    case 'testing':
    case 'review':
      return 'laboratory';
    case 'design':
    case 'art':
      return 'studio';
    default:
      return 'workshop';
  }
}

export function stationSemanticsFor(
  facilityType: string | undefined,
  kind?: string
): FacilityStationSemantics {
  if (facilityType !== facilityTypeForKind(kind)) return WORKSHOP_STATION_SEMANTICS;

  switch (kind) {
    case 'research':
      return RESEARCH_STATION_SEMANTICS;
    case 'writing':
      return WRITING_STATION_SEMANTICS;
    case 'teaching':
      return TEACHING_STATION_SEMANTICS;
    case 'test':
    case 'testing':
      return TESTING_STATION_SEMANTICS;
    case 'review':
      return REVIEW_STATION_SEMANTICS;
    case 'design':
      return DESIGN_STATION_SEMANTICS;
    case 'art':
      return ART_STATION_SEMANTICS;
    default:
      return WORKSHOP_STATION_SEMANTICS;
  }
}
