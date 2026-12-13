export type VoiceCompanionGesture =
  | 'rest' | 'nod' | 'comfort' | 'consider' | 'wonder' | 'wave' | 'jump' | 'laugh' | 'shrug'
  | 'bow' | 'dance' | 'look' | 'shake' | 'stretch' | 'typing' | 'workflow' | 'reassure' | 'welcome'
  | 'listen' | 'present' | 'cheer' | 'breathe' | 'salute' | 'thanks' | 'offer' | 'point' | 'ponder'
  | 'shy' | 'chuckle' | 'flinch' | 'steady' | 'groove' | 'peek' | 'farewell' | 'count' | 'compare'
  | 'recall' | 'devices' | 'time' | 'tiny' | 'wide' | 'pause' | 'approve' | 'invite' | 'highFive'
  | 'trace' | 'leanIn' | 'acknowledge' | 'lookUp' | 'glance' | 'shift' | 'shoulderLift' | 'bounce'
  | 'gather' | 'straighten' | 'softShake' | 'release' | 'underline'
  | 'realization' | 'reconsider' | 'apologeticDip' | 'hesitantReach'
  | 'quietCelebration' | 'doubleTake' | 'listeningAdjustment' | 'thoughtfulPacing'
  | 'friendlyBob' | 'returnAttention' | 'suppressedLaugh' | 'encouragingPush';

export type VoiceCompanionFace =
  | 'Neutral' | 'Happy' | 'Curious' | 'Surprised' | 'Excited' | 'Thinking' | 'Focused' | 'Soft'
  | 'Grateful' | 'Pensive' | 'Skeptical' | 'Sleep' | 'Wink' | 'Concerned' | 'Sad' | 'Determined'
  | 'Amazed' | 'Adoring' | 'Puzzled' | 'Deadpan' | 'Delighted' | 'Bashful' | 'Relieved' | 'Playful'
  | 'Startled' | 'Scanning' | 'Attentive' | 'Hopeful' | 'Serious' | 'Assured' | 'Drowsy' | 'Spark'
  | 'Proud' | 'Fascinated' | 'Amused' | 'Sheepish' | 'Reassured' | 'Sympathetic' | 'PleasantSurprise'
  | 'Anticipating' | 'Engaged' | 'Uncertain'
  | 'Realization' | 'Apologetic' | 'SuppressedAmusement' | 'Disappointed'
  | 'Intrigued' | 'Hesitant' | 'KnowingSmile' | 'Admiration'
  | 'CompassionateConcern';

export type VoiceCompanionMood =
  | 'steady' | 'warm' | 'bright' | 'tender' | 'curious' | 'focused' | 'playful' | 'reflective'
  | 'serene' | 'proud' | 'earnest' | 'cautious' | 'patient' | 'inspired' | 'solemn' | 'confident'
  | 'relieved' | 'fascinated' | 'amused' | 'compassionate' | 'anticipatory' | 'engaged'
  | 'optimistic' | 'protective' | 'reassuring' | 'nostalgic'
  | 'motivated' | 'contemplative' | 'affectionate' | 'encouraging'
  | 'content';

export type VoiceCompanionDelivery =
  | 'still' | 'light' | 'natural' | 'emphatic';

export type VoiceCompanionStyle =
  | 'calm' | 'balanced' | 'lively';

export interface VoiceCompanionPose {
  gesture: VoiceCompanionGesture;
  face: VoiceCompanionFace;
}

export type VoiceCompanionActivity = 'working' | 'researching' | 'tool' | 'approval' | 'completed' | 'failed' | 'cancelled';

export interface VoiceCompanionStep extends VoiceCompanionPose {
  phase: 'lead' | 'bridge' | 'settle';
  mood: VoiceCompanionMood;
  delivery: VoiceCompanionDelivery;
  style: VoiceCompanionStyle;
}

export interface VoiceCompanionDirection extends VoiceCompanionPose {
  /** Brief lead and bridge before this main pose, then an optional quiet settle on speech ending. */
  sequence?: VoiceCompanionStep[];
  mood: VoiceCompanionMood;
  delivery: VoiceCompanionDelivery;
  style: VoiceCompanionStyle;
}

interface VoiceCompanionContext {
  /** The prior response may be passed directly. The client omits its playback sequence. */
  previous?: VoiceCompanionPose & {
    mood: VoiceCompanionMood;
    delivery?: VoiceCompanionDelivery;
    style?: VoiceCompanionStyle;
  };
  recent?: VoiceCompanionPose[];
  style?: VoiceCompanionStyle;
}

export type VoiceCompanionDirectionRequest = VoiceCompanionContext & ({
  /** One to four captions including a user turn, up to 480 UTF-16 units each. */
  lines: { speaker: 'user' | 'assistant'; text: string }[];
  /** Allow the configured model to use eligible preferences and identity traits. */
  personalize?: boolean;
  activity?: never;
} | {
  /** Presentation hint only. Never forwards a transcript, acts on a task or approves work. */
  activity: VoiceCompanionActivity;
  lines: [];
  personalize?: never;
});
